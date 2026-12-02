import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { prisma } from '../src/shared/prisma.js'
import { alignClassicRules } from '../src/modules/point-rules/rules.js'
import { assertConnectedToSafeTestDb } from './db-guard.js'
import { cleanupAutotestUsers } from './auth-helpers.js'
import {
  createAdminSession,
  createHostSession,
  createPlayerSession,
  createPublishedNight,
} from './booking-helpers.js'
import {
  CLASSIC_ROLES_8,
  clearNonTestRatings,
  createStartedNight,
  deleteNight,
  deleteParty,
  ensureClassicTestRules,
  expectedTotalsForParty,
  getMeStats,
  getRating,
  getResults,
  hoursAgo,
  hoursFromNow,
  partyPayload,
  publishResults,
  ratingRow,
  saveDraft,
  seedConfirmedPlayers,
  setupHostNightPlayers,
} from './results-helpers.js'
import {
  EXPECTED_CLASSIC_BASE,
  expectedLine,
  expectedRoleWon,
  expectedRound2,
  expectedWinRate,
} from './results-score-math.js'

describe('Results & Rating API — внесение результатов и рейтинг (§4.3)', () => {
  const app = createApp()

  beforeAll(async () => {
    await assertConnectedToSafeTestDb(prisma)
    await ensureClassicTestRules(prisma)
  })

  beforeEach(async () => {
    await cleanupAutotestUsers(prisma)
    await clearNonTestRatings(prisma)
  })

  afterAll(async () => {
    await cleanupAutotestUsers(prisma)
    await prisma.$disconnect()
  })

  it('1. доступ к результатам: только HOST; PLAYER/ADMIN/гость — отказ', async () => {
    const host = await createHostSession(app, prisma, { nick: 'ХостДоступ' })
    const night = await createStartedNight(prisma, { hostId: host.user.id, title: 'Доступ' })
    await seedConfirmedPlayers(app, prisma, night, 8, 'A')

    const asHost = await getResults(app, night.id, host.cookie)
    expect(asHost.status).toBe(200)
    expect(asHost.body.held).toBe(true)

    const player = await createPlayerSession(app, prisma, { nick: 'ИгрокДоступ' })
    expect((await getResults(app, night.id, player.cookie)).status).toBe(403)
    expect((await publishResults(app, night.id, player.cookie, [])).status).toBe(403)

    const admin = await createAdminSession(app, prisma, { nick: 'АдминДоступ' })
    expect((await getResults(app, night.id, admin.cookie)).status).toBe(403)

    const guest = await request(app).get(`/api/games/${night.id}/results`)
    expect(guest.status).toBe(403)
  })

  it('2. до начала вечера сохранить/опубликовать результаты нельзя', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, {
      startsAt: hoursFromNow(6),
      title: 'Ещё не начался',
    })
    // Future night: GET отражает started:false
    const sheet = await getResults(app, night.id, host.cookie)
    expect(sheet.status).toBe(200)
    expect(sheet.body.started).toBe(false)
    expect(sheet.body.held).toBeNull()

    const party = partyPayload(players, { winningSide: 'CITY' })
    const draft = await saveDraft(app, night.id, host.cookie, [party])
    expect(draft.status).toBe(400)
    expect(draft.body.error).toMatch(/ещё не начался/i)

    const pub = await publishResults(app, night.id, host.cookie, [party])
    expect(pub.status).toBe(400)
    expect(pub.body.error).toMatch(/ещё не начался/i)
  })

  it('3. меньше 8 подтверждённых — вечер не состоялся; при 8 — можно вести протокол', async () => {
    const host = await createHostSession(app, prisma, { nick: 'ХостМин' })
    const night7 = await createStartedNight(prisma, { hostId: host.user.id, title: 'Семь' })
    await seedConfirmedPlayers(app, prisma, night7, 7, 'S')

    const low = await getResults(app, night7.id, host.cookie)
    expect(low.status).toBe(200)
    expect(low.body.held).toBe(false)
    expect(low.body.confirmedCount).toBe(7)
    expect(low.body.minimum).toBe(8)

    const players7 = await prisma.booking.findMany({
      where: { gameNightId: night7.id },
      include: { user: true },
    })
    const fakeParty = {
      winningSide: 'CITY',
      players: players7.map((b, i) => ({
        userId: b.userId,
        attendance: 'PRESENT',
        role: CLASSIC_ROLES_8[i] || 'CIVILIAN',
        extraPoints: 0,
      })),
    }
    const denied = await publishResults(app, night7.id, host.cookie, [fakeParty])
    expect(denied.status).toBe(400)
    expect(denied.body.error).toMatch(/меньше 8/i)

    const night8 = await createStartedNight(prisma, { hostId: host.user.id, title: 'Восемь' })
    await seedConfirmedPlayers(app, prisma, night8, 8, 'E')
    const ok = await getResults(app, night8.id, host.cookie)
    expect(ok.status).toBe(200)
    expect(ok.body.held).toBe(true)
    expect(ok.body.confirmedCount).toBe(8)
    expect(ok.body.parties.length).toBeGreaterThanOrEqual(1)

    const schedule = await request(app).get('/api/games').set('Cookie', host.cookie)
    expect(schedule.status).toBe(200)
    expect(schedule.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: night7.id, taken: 7, held: false, scheduleState: 'NO_GAMES', resultsStatus: null }),
      expect.objectContaining({ id: night8.id, taken: 8, held: true, scheduleState: 'COMPLETED', resultsStatus: null }),
    ]))
  })

  it('4. черновик сохраняется и перечитывается', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Черновик' })
    const party = partyPayload(players, { winningSide: 'MAFIA', extras: [0, 0.5, 0, 0, 0, 0, 0, 0] })
    const save = await saveDraft(app, night.id, host.cookie, [party])
    expect(save.status).toBe(200)
    expect(save.body.persisted).toBe(true)
    expect(save.body.parties[0].status).toBe('DRAFT')
    expect(save.body.parties[0].winningSide).toBe('MAFIA')

    const reload = await getResults(app, night.id, host.cookie)
    expect(reload.status).toBe(200)
    expect(reload.body.persisted).toBe(true)
    expect(reload.body.parties).toHaveLength(1)
    expect(reload.body.parties[0].winningSide).toBe('MAFIA')
    expect(reload.body.parties[0].players[1].extraPoints).toBe(0.5)
    expect(reload.body.parties[0].status).toBe('DRAFT')
    const schedule = await request(app).get('/api/games').set('Cookie', host.cookie)
    expect(schedule.body).toContainEqual(expect.objectContaining({
      id: night.id,
      scheduleState: 'COMPLETED',
      resultsStatus: 'DRAFT',
    }))
  })

  it('5. черновик не меняет рейтинг и личную статистику', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'ДрафтРейтинг' })
    const beforeRating = await getRating(app)
    expect(beforeRating.status).toBe(200)
    const beforeStats = await getMeStats(app, players[0].cookie)
    expect(beforeStats.body).toMatchObject({ points: 0, games: 0, wins: 0, winRate: null })

    const save = await saveDraft(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY' }),
    ])
    expect(save.status).toBe(200)

    expect(await ratingRow(prisma, players[0].user.id)).toBeNull()
    const afterRating = await getRating(app)
    const ids = new Set(players.map((p) => p.user.id))
    expect(afterRating.body.filter((r) => ids.has(r.id))).toHaveLength(0)

    const afterStats = await getMeStats(app, players[0].cookie)
    expect(afterStats.body).toMatchObject({ points: 0, games: 0, wins: 0 })
  })

  it('6. публикация без партий отклоняется', async () => {
    const { host, night } = await setupHostNightPlayers(app, prisma, { title: 'Без партий' })
    const res = await publishResults(app, night.id, host.cookie, [])
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/хотя бы одна партия/i)
  })

  it('7. публикация без стороны победы или без ролей отклоняется', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Валидация' })

    const noWinner = partyPayload(players, { winningSide: '' })
    const r1 = await publishResults(app, night.id, host.cookie, [noWinner])
    expect(r1.status).toBe(400)
    expect(r1.body.error).toMatch(/сторона победы/i)

    const noRoles = partyPayload(players, {
      winningSide: 'CITY',
      roles: ['', '', '', '', '', '', '', ''],
    })
    const r2 = await publishResults(app, night.id, host.cookie, [noRoles])
    expect(r2.status).toBe(400)
    expect(r2.body.error).toMatch(/нужна роль/i)
  })

  it('8. доп. очки: диапазон 0–100, шагсть до сотых, шаг; невалидные значения — отказ', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Бонусы' })

    const okCases = [0, 0.01, 1.5, '2,25', 100]
    for (const extra of okCases) {
      const party = partyPayload(players, {
        winningSide: 'CITY',
        extras: [extra, 0, 0, 0, 0, 0, 0, 0],
      })
      const res = await saveDraft(app, night.id, host.cookie, [party])
      expect(res.status, `extra=${extra}`).toBe(200)
      const stored = res.body.parties[0].players[0].extraPoints
      const expected = expectedLine('PRESENT', 'DON', 'CITY', extra)
      expect(stored).toBe(expected.extra)
    }

    const badCases = [-1, 100.01, 1.001, 'abc', '1.234']
    for (const extra of badCases) {
      const party = partyPayload(players, {
        winningSide: 'CITY',
        extras: [extra, 0, 0, 0, 0, 0, 0, 0],
      })
      const res = await saveDraft(app, night.id, host.cookie, [party])
      expect(res.status, `bad extra=${extra}`).toBe(400)
      expect(res.body.error).toMatch(/дополнительные очки/i)
    }
  })

  it('9. базовые очки по роли и исходу — по живым правилам CLASSIC', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'База' })
    const roles = CLASSIC_ROLES_8
    const party = partyPayload(players, { winningSide: 'CITY', roles })
    const res = await publishResults(app, night.id, host.cookie, [party])
    expect(res.status).toBe(200)

    for (let i = 0; i < players.length; i += 1) {
      const role = roles[i]
      const expected = EXPECTED_CLASSIC_BASE[`${role}|CITY`]
      const row = res.body.parties[0].players.find((p) => p.userId === players[i].user.id)
      expect(row.basePoints, role).toBe(expected)
      expect(row.role).toBe(role)
    }

    // Поражение города (победа мафии) — зеркальные базы.
    const { host: h2, night: n2, players: p2 } = await setupHostNightPlayers(app, prisma, {
      title: 'БазаМафия',
      nickPrefix: 'M',
    })
    const mafiaWin = await publishResults(app, n2.id, h2.cookie, [
      partyPayload(p2, { winningSide: 'MAFIA', roles }),
    ])
    expect(mafiaWin.status).toBe(200)
    for (let i = 0; i < p2.length; i += 1) {
      const role = roles[i]
      const expected = EXPECTED_CLASSIC_BASE[`${role}|MAFIA`]
      const row = mafiaWin.body.parties[0].players.find((p) => p.userId === p2[i].user.id)
      expect(row.basePoints, role).toBe(expected)
    }
    void host
    void night
  })

  it('10. итог строки = база + бонус (независимо посчитанный)', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Сумма' })
    const extras = [0.5, 0, 1.25, 0, 0, 0, 2, 0]
    const party = partyPayload(players, { winningSide: 'CITY', extras })
    const res = await publishResults(app, night.id, host.cookie, [party])
    expect(res.status).toBe(200)

    const expected = expectedTotalsForParty(players, { winningSide: 'CITY', extras })
    for (const exp of expected) {
      const row = res.body.parties[0].players.find((p) => p.userId === exp.userId)
      expect(row.basePoints).toBe(exp.base)
      expect(row.extraPoints).toBe(exp.extra)
      expect(row.total).toBe(exp.total)
      expect(row.total).toBe(expectedRound2(exp.base + exp.extra))
    }
  })

  it('11. SKIPPED — 0 очков, не считает игру/победу в рейтинге', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Пропуск' })
    const party = partyPayload(players, {
      winningSide: 'CITY',
      skippedIndexes: [0],
    })
    const res = await publishResults(app, night.id, host.cookie, [party])
    expect(res.status).toBe(200)
    const skipped = res.body.parties[0].players.find((p) => p.userId === players[0].user.id)
    expect(skipped.attendance).toBe('SKIPPED')
    expect(skipped.basePoints).toBe(0)
    expect(skipped.extraPoints).toBe(0)
    expect(skipped.total).toBe(0)

    expect(await ratingRow(prisma, players[0].user.id)).toBeNull()
    const stats = await getMeStats(app, players[0].cookie)
    expect(stats.body).toMatchObject({ points: 0, games: 0, wins: 0, winRate: null })

    // Участник с игрой есть в рейтинге.
    const present = await ratingRow(prisma, players[3].user.id) // SHERIFF win CITY
    expect(present).not.toBeNull()
    expect(present.games).toBe(1)
  })

  it('12. несколько партий — очки суммируются за вечер', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Две партии' })
    const p1 = partyPayload(players, { winningSide: 'CITY' })
    const p2 = partyPayload(players, {
      winningSide: 'MAFIA',
      extras: [0.1, 0, 0, 0, 0, 0, 0, 0],
    })
    const res = await publishResults(app, night.id, host.cookie, [p1, p2])
    expect(res.status).toBe(200)
    expect(res.body.parties).toHaveLength(2)

    for (let i = 0; i < players.length; i += 1) {
      const a = expectedLine('PRESENT', CLASSIC_ROLES_8[i], 'CITY', 0)
      const b = expectedLine('PRESENT', CLASSIC_ROLES_8[i], 'MAFIA', i === 0 ? 0.1 : 0)
      const expectedTotal = expectedRound2(a.total + b.total)
      const fromTotals = res.body.totals.find((t) => t.key === `user:${players[i].user.id}`)
      expect(fromTotals, `totals for ${players[i].user.displayName}`).toBeTruthy()
      expect(fromTotals.total).toBe(expectedTotal)

      const row = await ratingRow(prisma, players[i].user.id)
      expect(Number(row.points)).toBe(expectedTotal)
      expect(row.games).toBe(2)
    }
  })

  it('13. после публикации обновляются ratings, GET /rating и /me/stats', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Публикация' })
    const roles = CLASSIC_ROLES_8
    const res = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY', roles }),
    ])
    expect(res.status).toBe(200)

    const sheriff = players[3]
    const expected = expectedLine('PRESENT', 'SHERIFF', 'CITY', 0)
    expect(expectedRoleWon('SHERIFF', 'CITY')).toBe(true)

    const db = await ratingRow(prisma, sheriff.user.id)
    expect(Number(db.points)).toBe(expected.total)
    expect(db.games).toBe(1)
    expect(db.wins).toBe(1)

    const rating = await getRating(app)
    expect(rating.status).toBe(200)
    const apiRow = rating.body.find((r) => r.id === sheriff.user.id)
    expect(apiRow).toMatchObject({
      points: expected.total,
      games: 1,
      wins: 1,
      winRate: expectedWinRate(1, 1),
    })

    const stats = await getMeStats(app, sheriff.cookie)
    expect(stats.body).toMatchObject({
      points: expected.total,
      games: 1,
      wins: 1,
      winRate: 100,
    })
    void host
    void night
  })

  it('14. повторная публикация не удваивает очки (полный пересчёт)', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Репаблиш' })
    const party = partyPayload(players, { winningSide: 'CITY' })
    const first = await publishResults(app, night.id, host.cookie, [party])
    expect(first.status).toBe(200)
    const partyId = first.body.parties[0].id

    const before = await ratingRow(prisma, players[3].user.id)
    const again = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY', partyId }),
    ])
    expect(again.status).toBe(200)

    const after = await ratingRow(prisma, players[3].user.id)
    expect(Number(after.points)).toBe(Number(before.points))
    expect(after.games).toBe(before.games)

    const parties = await prisma.party.count({
      where: { gameNightId: night.id, status: { in: ['PUBLISHED', 'DONE'] } },
    })
    expect(parties).toBe(1)
  })

  it('15. win% считается; при 0 игр winRate = null и строки рейтинга нет', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'WinRate' })
    // Один пропуск — 0 игр; шериф — победа города.
    const res = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY', skippedIndexes: [0] }),
    ])
    expect(res.status).toBe(200)

    const zero = await getMeStats(app, players[0].cookie)
    expect(zero.body.winRate).toBeNull()
    expect(zero.body.games).toBe(0)

    const winner = await getMeStats(app, players[3].cookie)
    expect(winner.body.winRate).toBe(100)

    // Мафия проиграла при CITY.
    const loser = await getMeStats(app, players[0].cookie)
    expect(loser.body.games).toBe(0)

    const mafia = await getMeStats(app, players[1].cookie)
    expect(mafia.body).toMatchObject({ games: 1, wins: 0, winRate: 0 })
    void host
    void night
  })

  it('16. рейтинг сортируется по очкам desc, затем по нику', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, {
      title: 'Сортировка',
      nickPrefix: 'Z',
    })
    // Задаём ники явно для tie-break.
    await prisma.user.update({ where: { id: players[4].user.id }, data: { displayName: 'Аня' } })
    await prisma.user.update({ where: { id: players[5].user.id }, data: { displayName: 'Боря' } })
    players[4].user.displayName = 'Аня'
    players[5].user.displayName = 'Боря'

    // Одинаковые CIVILIAN + CITY → 1 очко у Ани и Бори; шериф 1.25 выше.
    const res = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY' }),
    ])
    expect(res.status).toBe(200)

    const rating = await getRating(app)
    expect(rating.status).toBe(200)
    const ids = new Set(players.map((p) => p.user.id))
    const rows = rating.body.filter((r) => ids.has(r.id))
    for (let i = 1; i < rows.length; i += 1) {
      const prev = rows[i - 1]
      const cur = rows[i]
      const pointsOk = prev.points > cur.points
        || (prev.points === cur.points && prev.nick.localeCompare(cur.nick, 'ru') <= 0)
      expect(pointsOk, `${prev.nick}(${prev.points}) vs ${cur.nick}(${cur.points})`).toBe(true)
    }
    const tied = rows.filter((r) => r.points === 1 && (r.nick === 'Аня' || r.nick === 'Боря'))
    if (tied.length === 2) {
      expect(tied[0].nick).toBe('Аня')
      expect(tied[1].nick).toBe('Боря')
    }
    void host
    void night
  })

  it('17. пустой ratings пересобирается из опубликованных; игроки без игр не попадают', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Rebuild' })
    const pub = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY', skippedIndexes: [7] }),
    ])
    expect(pub.status).toBe(200)

    await prisma.rating.deleteMany()
    expect(await prisma.rating.count()).toBe(0)

    const rating = await getRating(app)
    expect(rating.status).toBe(200)
    const ids = new Set(players.map((p) => p.user.id))
    const rows = rating.body.filter((r) => ids.has(r.id))
    expect(rows.length).toBe(7) // 8-й skipped
    expect(rows.every((r) => r.games > 0)).toBe(true)
    expect(rows.find((r) => r.id === players[7].user.id)).toBeUndefined()
    void host
    void night
  })

  it('18. удаление опубликованной партии/вечера обновляет рейтинг через API', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Удаление' })
    const first = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY' }),
      partyPayload(players, { winningSide: 'MAFIA' }),
    ])
    expect(first.status).toBe(200)
    expect(first.body.parties).toHaveLength(2)
    const partyA = first.body.parties[0].id
    const partyB = first.body.parties[1].id

    const before = await ratingRow(prisma, players[3].user.id)
    expect(before.games).toBe(2)

    const delParty = await deleteParty(app, night.id, partyB, host.cookie)
    expect(delParty.status).toBe(200)
    expect(delParty.body.parties.map((p) => p.id)).toEqual([partyA])

    const mid = await ratingRow(prisma, players[3].user.id)
    expect(mid.games).toBe(1)
    expect(Number(mid.points)).toBe(expectedLine('PRESENT', 'SHERIFF', 'CITY', 0).total)

    const delNight = await deleteNight(app, night.id, host.cookie)
    expect(delNight.status).toBe(200)
    expect(delNight.body).toMatchObject({ ok: true, id: night.id })

    expect(await ratingRow(prisma, players[3].user.id)).toBeNull()
    const rating = await getRating(app)
    expect(rating.body.find((r) => r.id === players[3].user.id)).toBeUndefined()
  })

  it('19. черновик поверх опубликованных результатов — 409, рейтинг не трогается', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'ДрафтПослеПубликации' })
    const pub = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY' }),
    ])
    expect(pub.status).toBe(200)
    const before = await ratingRow(prisma, players[0].user.id)

    const draft = await saveDraft(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'MAFIA' }),
    ])
    expect(draft.status).toBe(409)
    const parties = await prisma.party.findMany({ where: { gameNightId: night.id } })
    expect(parties.every((p) => p.status === 'PUBLISHED')).toBe(true)
    expect(await ratingRow(prisma, players[0].user.id)).toEqual(before)
  })

  it('20. протокол отменённого вечера не сохраняется', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Отменённый' })
    await prisma.gameNight.update({ where: { id: night.id }, data: { status: 'CANCELLED' } })
    const res = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY' }),
    ])
    expect(res.status).toBe(409)
    expect(await prisma.party.count({ where: { gameNightId: night.id } })).toBe(0)
  })

  it('21. публичный рейтинг не отдаёт email игроков', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'БезПочты' })
    await publishResults(app, night.id, host.cookie, [partyPayload(players, { winningSide: 'CITY' })])
    const rating = await request(app).get('/api/rating')
    expect(rating.status).toBe(200)
    expect(rating.body.length).toBeGreaterThan(0)
    expect(rating.body.some((row) => 'email' in row)).toBe(false)
  })

  it('22. сумма очков без хвоста плавающей точки (0.1 + 0.2 = 0.3)', async () => {
    const { host, night, players } = await setupHostNightPlayers(app, prisma, { title: 'Округление' })
    // Игрок 0 — дон, победа города: база 0, остаются только доп. очки.
    const pub = await publishResults(app, night.id, host.cookie, [
      partyPayload(players, { winningSide: 'CITY', extras: { 0: 0.1 } }),
      partyPayload(players, { winningSide: 'CITY', extras: { 0: 0.2 } }),
    ])
    expect(pub.status).toBe(200)
    const stats = await getMeStats(app, players[0].cookie)
    expect(stats.body.points).toBe(0.3)

    await prisma.rating.deleteMany()
    const rating = await getRating(app)
    expect(rating.body.find((r) => r.id === players[0].user.id)?.points).toBe(0.3)
  })

  it('23. правила очков: удалённое не возвращается, пустая таблица заполняется 8 правилами', async () => {
    await assertConnectedToSafeTestDb(prisma)
    const sheriff = await prisma.pointRule.findFirst({
      where: { format: 'CLASSIC', playerRole: 'SHERIFF', gameResult: 'CITY' },
    })
    await prisma.pointRule.delete({ where: { id: sheriff.id } })
    await alignClassicRules()
    expect(await prisma.pointRule.count({
      where: { format: 'CLASSIC', playerRole: 'SHERIFF', gameResult: 'CITY' },
    })).toBe(0)

    await prisma.pointRule.deleteMany()
    await alignClassicRules()
    expect(await prisma.pointRule.count({ where: { format: 'CLASSIC' } })).toBe(8)

    // Вернуть правила к ожидаемым значениям для остальных тестов.
    await ensureClassicTestRules(prisma)
  })
})
