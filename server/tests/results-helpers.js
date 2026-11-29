import request from 'supertest'
import { assertConnectedToSafeTestDb } from './db-guard.js'
import {
  createHostSession,
  createPlayerSession,
  createPublishedNight,
  hoursAgo,
  hoursFromNow,
} from './booking-helpers.js'
import { TEST_EMAIL_PREFIX } from './auth-helpers.js'
import { expectedLine } from './results-score-math.js'

export { hoursAgo, hoursFromNow }

/** Ensure CLASSIC rules match the documented live defaults (idempotent). */
export async function ensureClassicTestRules(prisma) {
  await assertConnectedToSafeTestDb(prisma)
  const rows = [
    ['CIVILIAN', 'CITY', 1],
    ['CIVILIAN', 'MAFIA', 0],
    ['SHERIFF', 'CITY', 1.25],
    ['SHERIFF', 'MAFIA', 0],
    ['MAFIA', 'CITY', 0],
    ['MAFIA', 'MAFIA', 1],
    ['DON', 'CITY', 0],
    ['DON', 'MAFIA', 1],
  ]
  for (const [playerRole, gameResult, points] of rows) {
    const existing = await prisma.pointRule.findFirst({
      where: { format: 'CLASSIC', playerRole, gameResult },
    })
    if (existing) {
      await prisma.pointRule.update({
        where: { id: existing.id },
        data: { points, isActive: true },
      })
    } else {
      await prisma.pointRule.create({
        data: { format: 'CLASSIC', playerRole, gameResult, points, isActive: true },
      })
    }
  }
}

/**
 * Isolate rating/list noise: remove rating rows for non-test players only when they exist.
 * Does NOT delete non-test users/nights — only ratings of non-autotest players so /api/rating
 * reflects test players after rebuild from published test parties.
 * Non-test published parties would still pollute computeRatingRows — so tests must only
 * publish autotest nights, and cleanup removes those. For empty nox_test this is fine.
 */
export async function clearNonTestRatings(prisma) {
  await assertConnectedToSafeTestDb(prisma)
  await prisma.rating.deleteMany({
    where: {
      user: { email: { not: { startsWith: TEST_EMAIL_PREFIX } } },
    },
  })
}

export async function createStartedNight(prisma, {
  hostId,
  capacity = 12,
  title = 'Результаты-вечер',
  playerCount = 8,
  format = 'CLASSIC',
  startsAt = hoursAgo(2),
} = {}) {
  return createPublishedNight(prisma, {
    hostId,
    capacity: Math.max(capacity, playerCount),
    title,
    format,
    status: 'PUBLISHED',
    startsAt,
  })
}

export async function seedConfirmedPlayers(app, prisma, night, count, nickPrefix = 'R') {
  const players = []
  for (let i = 0; i < count; i += 1) {
    const nick = `${nickPrefix}${String(i + 1).padStart(2, '0')}`
    const session = await createPlayerSession(app, prisma, { nick })
    await prisma.booking.create({
      data: {
        gameNightId: night.id,
        userId: session.user.id,
        status: 'CONFIRMED',
      },
    })
    players.push(session)
  }
  return players
}

/** Classic 8-seat sheet: 1 DON, 2 MAFIA, 1 SHERIFF, 4 CIVILIAN. */
export const CLASSIC_ROLES_8 = [
  'DON',
  'MAFIA',
  'MAFIA',
  'SHERIFF',
  'CIVILIAN',
  'CIVILIAN',
  'CIVILIAN',
  'CIVILIAN',
]

export function partyPayload(players, {
  winningSide = 'CITY',
  roles = CLASSIC_ROLES_8,
  extras = null,
  skippedIndexes = [],
  partyId = null,
} = {}) {
  const skip = new Set(skippedIndexes)
  return {
    id: partyId,
    winningSide,
    players: players.map((p, index) => {
      const attendance = skip.has(index) ? 'SKIPPED' : 'PRESENT'
      // Keep '' when caller intentionally clears roles (do not coerce to CIVILIAN).
      const role = attendance === 'SKIPPED'
        ? ''
        : (roles[index] !== undefined && roles[index] !== null ? roles[index] : 'CIVILIAN')
      const extraPoints = extras ? extras[index] ?? 0 : 0
      return {
        userId: p.user.id,
        attendance,
        role,
        extraPoints,
        note: '',
      }
    }),
  }
}

export function expectedTotalsForParty(players, opts) {
  const party = partyPayload(players, opts)
  return party.players.map((row, index) => {
    const line = expectedLine(row.attendance, row.role, opts.winningSide || 'CITY', row.extraPoints)
    return {
      userId: players[index].user.id,
      nick: players[index].user.displayName,
      ...line,
    }
  })
}

export function getResults(app, nightId, cookie) {
  return request(app).get(`/api/games/${nightId}/results`).set('Cookie', cookie)
}

export function postResults(app, nightId, cookie, body) {
  return request(app).post(`/api/games/${nightId}/results`).set('Cookie', cookie).send(body)
}

export function saveDraft(app, nightId, cookie, parties) {
  return postResults(app, nightId, cookie, { mode: 'draft', parties })
}

export function publishResults(app, nightId, cookie, parties) {
  return postResults(app, nightId, cookie, { mode: 'publish', parties })
}

export function deleteParty(app, nightId, partyId, cookie) {
  return request(app).delete(`/api/games/${nightId}/parties/${partyId}`).set('Cookie', cookie)
}

export function deleteNight(app, nightId, cookie) {
  return request(app).delete(`/api/games/${nightId}`).set('Cookie', cookie)
}

export function getRating(app) {
  return request(app).get('/api/rating')
}

export function getMeStats(app, cookie) {
  return request(app).get('/api/me/stats').set('Cookie', cookie)
}

export async function ratingRow(prisma, userId) {
  return prisma.rating.findUnique({ where: { userId } })
}

export async function setupHostNightPlayers(app, prisma, {
  playerCount = 8,
  title = 'Результаты-вечер',
  startsAt = hoursAgo(2),
  format = 'CLASSIC',
  nickPrefix = 'R',
} = {}) {
  await ensureClassicTestRules(prisma)
  await clearNonTestRatings(prisma)
  const host = await createHostSession(app, prisma, { nick: 'ВедущийРез' })
  const night = await createStartedNight(prisma, {
    hostId: host.user.id,
    playerCount,
    title,
    startsAt,
    format,
  })
  const players = await seedConfirmedPlayers(app, prisma, night, playerCount, nickPrefix)
  return { host, night, players }
}
