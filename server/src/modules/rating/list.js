import { prisma } from '../../shared/prisma.js'
import { scoreOf } from '../results/score.js'
import {
  applyPlay,
  emptyRoleBuckets,
  normalizeRole,
  roleStatsList,
  roleWon,
  winRate,
} from './wins.js'

function nightFilter() {
  return { status: { not: 'CANCELLED' } }
}

function partyFilter(ids) {
  return {
    attendanceStatus: { not: 'SKIPPED' },
    party: {
      status: { in: ['PUBLISHED', 'DONE'] },
      night: nightFilter(),
    },
    ...(ids.length ? { userId: { in: ids } } : { userId: -1 }),
  }
}

/** Aggregate standings from published party rows (global, no seasons). */
export async function computeRatingRows() {
  const players = await prisma.user.findMany({
    where: { role: 'PLAYER' },
    select: { id: true, displayName: true, email: true },
  })
  const ids = players.map((player) => player.id)
  const played = ids.length
    ? await prisma.partyPlayer.findMany({
      where: partyFilter(ids),
      select: {
        userId: true,
        playerName: true,
        playerRole: true,
        gameResult: true,
        basePoints: true,
        extraPoints: true,
        attendanceStatus: true,
      },
    })
    : []
  const stats = new Map(ids.map((id) => [id, {
    points: 0,
    games: 0,
    wins: 0,
    byRole: emptyRoleBuckets(),
  }]))
  for (const row of played) {
    if (!row.userId || !stats.has(row.userId)) continue
    const bucket = stats.get(row.userId)
    bucket.points += scoreOf(row)
    bucket.games += 1
    const won = roleWon(row.playerRole, row.gameResult)
    if (won === true) bucket.wins += 1
    const role = normalizeRole(row.playerRole)
    if (role && bucket.byRole.has(role)) {
      applyPlay(bucket.byRole.get(role), won)
    } else if (role) {
      if (!bucket.byRole.has(role)) {
        bucket.byRole.set(role, { role, label: role, games: 0, wins: 0 })
      }
      applyPlay(bucket.byRole.get(role), won)
    }
  }
  return players.map((player) => {
    const row = stats.get(player.id)
    return {
      id: player.id,
      email: player.email,
      nick: player.displayName,
      points: row.points,
      games: row.games,
      wins: row.wins,
      winRate: winRate(row.wins, row.games),
      byRole: roleStatsList(row.byRole),
    }
  })
}

/** Persist computed standings into ratings (source for Excel + /api/rating).
 *  Only players with at least one counted game get a row — no zero placeholders. */
export async function rebuildRatings() {
  const computed = await computeRatingRows()
  const active = computed.filter((row) => row.games > 0)
  const keep = []
  for (const row of active) {
    keep.push(row.id)
    await prisma.rating.upsert({
      where: { userId: row.id },
      create: {
        userId: row.id,
        points: row.points,
        games: row.games,
        wins: row.wins,
      },
      update: {
        points: row.points,
        games: row.games,
        wins: row.wins,
      },
    })
  }
  if (keep.length) {
    await prisma.rating.deleteMany({ where: { userId: { notIn: keep } } })
  } else {
    await prisma.rating.deleteMany()
  }
  return active
}

async function roleStatsByUser(ids) {
  const played = ids.length
    ? await prisma.partyPlayer.findMany({
      where: partyFilter(ids),
      select: {
        userId: true,
        playerRole: true,
        gameResult: true,
      },
    })
    : []
  const map = new Map(ids.map((id) => [id, emptyRoleBuckets()]))
  for (const row of played) {
    if (!row.userId || !map.has(row.userId)) continue
    const byRole = map.get(row.userId)
    const won = roleWon(row.playerRole, row.gameResult)
    const role = normalizeRole(row.playerRole)
    if (role && byRole.has(role)) applyPlay(byRole.get(role), won)
    else if (role) {
      if (!byRole.has(role)) byRole.set(role, { role, label: role, games: 0, wins: 0 })
      applyPlay(byRole.get(role), won)
    }
  }
  return map
}

export async function ratingList() {
  let stored = await prisma.rating.findMany({
    where: { user: { role: 'PLAYER' } },
    include: { user: { select: { id: true, displayName: true, email: true } } },
  })
  if (!stored.length) {
    const rebuilt = await rebuildRatings()
    return rebuilt.sort((a, b) => b.points - a.points || a.nick.localeCompare(b.nick, 'ru'))
  }
  const ids = stored.map((row) => row.userId)
  const byRoleMap = await roleStatsByUser(ids)
  return stored
    .map((row) => {
      const points = Number(row.points)
      const games = row.games
      const wins = row.wins
      return {
        id: row.user.id,
        email: row.user.email,
        nick: row.user.displayName,
        points,
        games,
        wins,
        winRate: winRate(wins, games),
        byRole: roleStatsList(byRoleMap.get(row.userId) || emptyRoleBuckets()),
      }
    })
    .sort((a, b) => b.points - a.points || a.nick.localeCompare(b.nick, 'ru'))
}

/** Stats for one user (PLAYER or anyone with published games). */
export async function playerGameStats(userId) {
  if (!userId) return null
  const played = await prisma.partyPlayer.findMany({
    where: {
      userId,
      attendanceStatus: { not: 'SKIPPED' },
      party: {
        status: { in: ['PUBLISHED', 'DONE'] },
        night: nightFilter(),
      },
    },
    select: {
      playerRole: true,
      gameResult: true,
      basePoints: true,
      extraPoints: true,
      attendanceStatus: true,
    },
  })
  const byRole = emptyRoleBuckets()
  let points = 0
  let games = 0
  let wins = 0
  for (const row of played) {
    points += scoreOf(row)
    games += 1
    const won = roleWon(row.playerRole, row.gameResult)
    if (won === true) wins += 1
    const role = normalizeRole(row.playerRole)
    if (role && byRole.has(role)) applyPlay(byRole.get(role), won)
    else if (role) {
      if (!byRole.has(role)) byRole.set(role, { role, label: role, games: 0, wins: 0 })
      applyPlay(byRole.get(role), won)
    }
  }
  return {
    points,
    games,
    wins,
    winRate: winRate(wins, games),
    byRole: roleStatsList(byRole),
  }
}
