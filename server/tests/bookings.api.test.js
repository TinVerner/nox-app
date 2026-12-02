import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { prisma } from '../src/shared/prisma.js'
import { assertConnectedToSafeTestDb } from './db-guard.js'
import { cleanupAutotestUsers } from './auth-helpers.js'
import {
  book,
  cancelBooking,
  createAdminSession,
  createHostSession,
  createPlayerSession,
  createPublishedNight,
  hoursAgo,
  hoursFromNow,
  hostNotifications,
  userNotifications,
  waitForHostNotifications,
} from './booking-helpers.js'

describe('Bookings API — запись на игровые вечера (§4.2)', () => {
  const app = createApp()
  let host

  beforeAll(async () => {
    await assertConnectedToSafeTestDb(prisma)
  })

  beforeEach(async () => {
    await cleanupAutotestUsers(prisma)
    host = await createHostSession(app, prisma, { nick: 'Ведущий Тест' })
  })

  afterAll(async () => {
    await cleanupAutotestUsers(prisma)
    await prisma.$disconnect()
  })

  it('1. успешная запись — статус CONFIRMED и уведомление ведущему', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2, title: 'Вечер CONFIRMED' })
    const player = await createPlayerSession(app, prisma, { nick: 'Анна' })

    const res = await book(app, night.id, player.cookie)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      gameNightId: night.id,
      userId: player.user.id,
      status: 'CONFIRMED',
    })

    const row = await prisma.booking.findUnique({ where: { id: res.body.id } })
    expect(row.status).toBe('CONFIRMED')

    const notes = await waitForHostNotifications(prisma, host.user.id, 1)
    expect(notes.length).toBe(1)
    expect(notes[0].message).toMatch(/Игрок Анна записался на/)
    expect(notes[0].message).toMatch(/Вечер CONFIRMED/)
    expect(notes[0].targetPath).toBe('/games')
  })

  it('2. запись в лист ожидания WAITING при заполненной вместимости', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 1, title: 'Вечер WAITING' })
    const first = await createPlayerSession(app, prisma, { nick: 'Первый' })
    const second = await createPlayerSession(app, prisma, { nick: 'Второй' })

    const a = await book(app, night.id, first.cookie)
    expect(a.status).toBe(201)
    expect(a.body.status).toBe('CONFIRMED')

    const b = await book(app, night.id, second.cookie)
    expect(b.status).toBe(201)
    expect(b.body.status).toBe('WAITING')

    const notes = await waitForHostNotifications(prisma, host.user.id, 2)
    expect(notes.map((n) => n.message).join('\n')).toMatch(/Игрок Второй встал в лист ожидания/)
  })

  it('3. лист ожидания ограничен 4 местами — пятый получает отказ', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 1, title: 'Полный лист' })
    const confirmed = await createPlayerSession(app, prisma, { nick: 'Место' })
    expect((await book(app, night.id, confirmed.cookie)).body.status).toBe('CONFIRMED')

    for (let i = 1; i <= 4; i += 1) {
      const waiter = await createPlayerSession(app, prisma, { nick: `Ждущий${i}` })
      const res = await book(app, night.id, waiter.cookie)
      expect(res.status).toBe(201)
      expect(res.body.status).toBe('WAITING')
    }

    const fifth = await createPlayerSession(app, prisma, { nick: 'Лишний' })
    const res = await book(app, night.id, fifth.cookie)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/лист ожидания полон/i)

    const waiting = await prisma.booking.count({ where: { gameNightId: night.id, status: 'WAITING' } })
    expect(waiting).toBe(4)
  })

  it('4. повторная запись того же игрока отклоняется', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 4 })
    const player = await createPlayerSession(app, prisma, { nick: 'Дубль' })
    expect((await book(app, night.id, player.cookie)).status).toBe(201)

    const again = await book(app, night.id, player.cookie)
    expect(again.status).toBe(409)
    expect(again.body.error).toMatch(/уже записана/i)
  })

  it('5. запись после дедлайна регистрации отклоняется', async () => {
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity: 4,
      startsAt: hoursFromNow(48),
      registrationDeadlineAt: hoursAgo(1),
    })
    const player = await createPlayerSession(app, prisma, { nick: 'Поздно' })
    const res = await book(app, night.id, player.cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/запись закрыта/i)
  })

  it('6. запись на уже начавшийся вечер отклоняется', async () => {
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity: 4,
      startsAt: hoursAgo(1),
    })
    const player = await createPlayerSession(app, prisma, { nick: 'Опоздал' })
    const res = await book(app, night.id, player.cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/запись закрыта/i)
  })

  it('7. запись на вечер с недопустимым статусом отклоняется', async () => {
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity: 4,
      status: 'DRAFT',
    })
    const player = await createPlayerSession(app, prisma, { nick: 'Черновик' })
    const res = await book(app, night.id, player.cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/запись закрыта/i)
  })

  it('8. запись на несуществующий вечер — 404', async () => {
    const player = await createPlayerSession(app, prisma, { nick: 'Сирота' })
    const res = await book(app, 99999999, player.cookie)
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/не найдена/i)
  })

  it('9. запись без авторизации — 401', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2 })
    const res = await request(app).post(`/api/games/${night.id}/book`).send({})
    expect(res.status).toBe(401)
    expect(res.body.error).toMatch(/сначала войди/i)
  })

  it('10. запись с ролью не PLAYER — 403', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2 })
    const admin = await createAdminSession(app, prisma, { nick: 'АдминЗапись' })
    const asHost = await book(app, night.id, host.cookie)
    expect(asHost.status).toBe(403)
    expect(asHost.body.error).toMatch(/только для игроков/i)

    const asAdmin = await book(app, night.id, admin.cookie)
    expect(asAdmin.status).toBe(403)
    expect(asAdmin.body.error).toMatch(/только для игроков/i)
  })

  it('11. отмена собственной записи — статус CANCELLED и уведомление ведущему', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2, title: 'Отмена своя' })
    const player = await createPlayerSession(app, prisma, { nick: 'Ольга' })
    const created = await book(app, night.id, player.cookie)
    expect(created.status).toBe(201)

    const res = await cancelBooking(app, created.body.id, player.cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })

    const row = await prisma.booking.findUnique({ where: { id: created.body.id } })
    expect(row.status).toBe('CANCELLED')
    expect(row.cancellationReason).toMatch(/отмена игроком/i)

    const notes = await waitForHostNotifications(prisma, host.user.id, 2)
    expect(notes.some((n) => /Игрок Ольга отменил запись/.test(n.message))).toBe(true)
  })

  it('12. отмена чужой записи запрещена', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2 })
    const owner = await createPlayerSession(app, prisma, { nick: 'Владелец' })
    const other = await createPlayerSession(app, prisma, { nick: 'Чужой' })
    const created = await book(app, night.id, owner.cookie)

    const res = await cancelBooking(app, created.body.id, other.cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/нельзя/i)

    const row = await prisma.booking.findUnique({ where: { id: created.body.id } })
    expect(row.status).toBe('CONFIRMED')
  })

  it('13. отмена записи на начавшийся вечер запрещена', async () => {
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity: 2,
      startsAt: hoursFromNow(2),
    })
    const player = await createPlayerSession(app, prisma, { nick: 'НеОтменю' })
    const created = await book(app, night.id, player.cookie)
    expect(created.status).toBe(201)

    await prisma.gameNight.update({
      where: { id: night.id },
      data: { startsAt: hoursAgo(1) },
    })

    const res = await cancelBooking(app, created.body.id, player.cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/прошедшую запись нельзя отменить/i)
  })

  it('14. повторная отмена уже отменённой записи — 409', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2 })
    const player = await createPlayerSession(app, prisma, { nick: 'Дважды' })
    const created = await book(app, night.id, player.cookie)
    expect((await cancelBooking(app, created.body.id, player.cookie)).status).toBe(200)

    const again = await cancelBooking(app, created.body.id, player.cookie)
    expect(again.status).toBe(409)
    expect(again.body.error).toMatch(/уже отменена/i)
  })

  it('15. при отмене CONFIRMED первый из очереди WAITING повышается (порядок updatedAt, id)', async () => {
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity: 1,
      title: 'Promote Queue',
    })
    const seat = await createPlayerSession(app, prisma, { nick: 'Сидящий' })
    const w1 = await createPlayerSession(app, prisma, { nick: 'Очередь1' })
    const w2 = await createPlayerSession(app, prisma, { nick: 'Очередь2' })

    const confirmed = await book(app, night.id, seat.cookie)
    expect(confirmed.body.status).toBe('CONFIRMED')

    const waitA = await book(app, night.id, w1.cookie)
    expect(waitA.body.status).toBe('WAITING')
    // Явно задаём порядок очереди как в коде: updatedAt ASC, затем id ASC.
    await prisma.booking.update({
      where: { id: waitA.body.id },
      data: { updatedAt: new Date('2026-01-01T10:00:00.000Z') },
    })

    const waitB = await book(app, night.id, w2.cookie)
    expect(waitB.body.status).toBe('WAITING')
    await prisma.booking.update({
      where: { id: waitB.body.id },
      data: { updatedAt: new Date('2026-01-01T11:00:00.000Z') },
    })

    const cancel = await cancelBooking(app, confirmed.body.id, seat.cookie)
    expect(cancel.status).toBe(200)

    const promoted = await prisma.booking.findUnique({ where: { id: waitA.body.id } })
    const stillWaiting = await prisma.booking.findUnique({ where: { id: waitB.body.id } })
    expect(promoted.status).toBe('CONFIRMED')
    expect(stillWaiting.status).toBe('WAITING')

    const promoteNotes = await userNotifications(prisma, w1.user.id)
    expect(promoteNotes.some((n) => /переведены из листа ожидания и записаны на «Promote Queue/.test(n.message))).toBe(true)
    expect(promoteNotes[0]?.targetPath).toBe('/bookings')

    const stillNotes = await userNotifications(prisma, w2.user.id)
    expect(stillNotes.filter((n) => /переведены из листа ожидания/.test(n.message))).toHaveLength(0)
  })

  it('16. отмена WAITING не вызывает promote', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 1, title: 'No Promote' })
    const seat = await createPlayerSession(app, prisma, { nick: 'Сидит' })
    const waiter = await createPlayerSession(app, prisma, { nick: 'Ждёт' })
    const later = await createPlayerSession(app, prisma, { nick: 'Позже' })

    expect((await book(app, night.id, seat.cookie)).body.status).toBe('CONFIRMED')
    const waiting = await book(app, night.id, waiter.cookie)
    expect(waiting.body.status).toBe('WAITING')
    const waiting2 = await book(app, night.id, later.cookie)
    expect(waiting2.body.status).toBe('WAITING')

    const cancel = await cancelBooking(app, waiting.body.id, waiter.cookie)
    expect(cancel.status).toBe(200)

    const seatRow = await prisma.booking.findUnique({ where: { id: (await prisma.booking.findFirst({ where: { userId: seat.user.id, gameNightId: night.id } })).id } })
    const laterRow = await prisma.booking.findUnique({ where: { id: waiting2.body.id } })
    expect(seatRow.status).toBe('CONFIRMED')
    expect(laterRow.status).toBe('WAITING')

    const promoteNotes = await userNotifications(prisma, later.user.id)
    expect(promoteNotes.filter((n) => /переведены из листа ожидания/.test(n.message))).toHaveLength(0)
  })

  it('17. повторная запись после отмены восстанавливает ту же строку', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 2 })
    const player = await createPlayerSession(app, prisma, { nick: 'Ребук' })
    const first = await book(app, night.id, player.cookie)
    expect(first.status).toBe(201)
    const bookingId = first.body.id

    expect((await cancelBooking(app, bookingId, player.cookie)).status).toBe(200)

    const second = await book(app, night.id, player.cookie)
    expect(second.status).toBe(201)
    expect(second.body.id).toBe(bookingId)
    expect(second.body.status).toBe('CONFIRMED')

    const rows = await prisma.booking.findMany({
      where: { gameNightId: night.id, userId: player.user.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('CONFIRMED')
    expect(rows[0].cancelledAt).toBeNull()
    expect(rows[0].cancellationReason).toBeNull()
  })

  it('18. гонка за последнее место — параллельные запросы и блокировка Postgres', async () => {
    const capacity = 3
    const night = await createPublishedNight(prisma, {
      hostId: host.user.id,
      capacity,
      title: 'Гонка мест',
    })

    // Заполняем capacity-1, затем параллельно бьёмся за последнее CONFIRMED.
    for (let i = 0; i < capacity - 1; i += 1) {
      const p = await createPlayerSession(app, prisma, { nick: `Prefill${i}` })
      const res = await book(app, night.id, p.cookie)
      expect(res.body.status).toBe('CONFIRMED')
    }

    // 6 параллельных запросов: 1 → CONFIRMED, до 4 → WAITING, остаток → 409 (лист полон).
    const racers = []
    for (let i = 0; i < 6; i += 1) {
      racers.push(await createPlayerSession(app, prisma, { nick: `Гонщик${i}` }))
    }

    const results = await Promise.all(racers.map((r) => book(app, night.id, r.cookie)))

    const raceConfirmed = results.filter((r) => r.status === 201 && r.body.status === 'CONFIRMED')
    const raceWaiting = results.filter((r) => r.status === 201 && r.body.status === 'WAITING')
    const raceRejected = results.filter((r) => r.status === 409)

    expect(raceConfirmed).toHaveLength(1)
    expect(raceWaiting.length).toBeLessThanOrEqual(4)
    expect(raceRejected.length).toBe(6 - 1 - raceWaiting.length)
    for (const res of raceRejected) {
      expect(res.body.error).toMatch(/лист ожидания полон/i)
    }

    const confirmed = await prisma.booking.count({
      where: { gameNightId: night.id, status: 'CONFIRMED' },
    })
    const waiting = await prisma.booking.count({
      where: { gameNightId: night.id, status: 'WAITING' },
    })

    // Главный инвариант гонки: FOR UPDATE не даёт превысить capacity.
    expect(confirmed).toBe(capacity)
    expect(waiting).toBe(raceWaiting.length)
    expect(waiting).toBeLessThanOrEqual(4)

    const expectedNotes = raceConfirmed.length + raceWaiting.length
    // Prefill also notified host; wait until race notifications are flushed.
    const notes = await waitForHostNotifications(
      prisma,
      host.user.id,
      (capacity - 1) + expectedNotes,
    )
    const raceNotes = notes.filter((n) => /Гонщик\d/.test(n.message))
    expect(raceNotes.length).toBe(expectedNotes)
  })

  it('19. игрок, снятый ведущим, не может записаться снова', async () => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 4, title: 'Снятие' })
    const player = await createPlayerSession(app, prisma, { nick: 'Снятый' })
    const booked = await book(app, night.id, player.cookie)
    expect(booked.status).toBe(201)

    const removed = await request(app)
      .delete(`/api/games/${night.id}/bookings/${booked.body.id}`)
      .set('Cookie', host.cookie)
      .send({ reason: 'нарушение правил' })
    expect(removed.status).toBe(200)

    const again = await book(app, night.id, player.cookie)
    expect(again.status).toBe(403)
    const row = await prisma.booking.findUnique({ where: { id: booked.body.id } })
    expect(row.status).toBe('CANCELLED')
  })

  it('20. цена вечера: сохраняется, проверяется и не меняется после первой записи', async () => {
    // PUBLISHED: без статуса сервер ставит PLANNED, и на такой вечер нельзя записаться.
    const base = { title: 'Платный', status: 'PUBLISHED', startsAt: hoursFromNow(48).toISOString(), endsAt: hoursFromNow(52).toISOString(), capacity: 10 }
    const created = await request(app).post('/api/games').set('Cookie', host.cookie).send({ ...base, price: '15,5' })
    expect(created.status).toBe(201)
    expect(created.body.price).toBe(15.5)

    for (const price of [-1, 10000, 'abc', 1.234]) {
      const bad = await request(app).post('/api/games').set('Cookie', host.cookie).send({ ...base, price })
      expect(bad.status, String(price)).toBe(400)
    }

    const id = created.body.id
    const free = await request(app).patch(`/api/games/${id}`).set('Cookie', host.cookie).send({ price: 0 })
    expect(free.status).toBe(200)
    expect(free.body.price).toBe(0)

    const player = await createPlayerSession(app, prisma, { nick: 'Платит' })
    expect((await book(app, id, player.cookie)).status).toBe(201)

    const locked = await request(app).patch(`/api/games/${id}`).set('Cookie', host.cookie).send({ price: 20 })
    expect(locked.status).toBe(409)
    const same = await request(app).patch(`/api/games/${id}`).set('Cookie', host.cookie).send({ price: 0, title: 'Бесплатный' })
    expect(same.status).toBe(200)
    expect(same.body).toMatchObject({ price: 0, title: 'Бесплатный' })

    const listed = await request(app).get('/api/games').set('Cookie', player.cookie)
    expect(listed.body.find((g) => g.id === id)?.price).toBe(0)
  })

  it.each([
    { occupied: false, status: 'CONFIRMED', message: /восстановил вашу запись/ },
    { occupied: true, status: 'WAITING', message: /вернул вас в лист ожидания/ },
  ])('21. возврат игрока в список со статусом $status', async ({ occupied, status, message }) => {
    const night = await createPublishedNight(prisma, { hostId: host.user.id, capacity: 1, title: 'Возврат' })
    const player = await createPlayerSession(app, prisma, { nick: 'Вернувшийся' })
    const booked = await book(app, night.id, player.cookie)
    expect(booked.status).toBe(201)
    const removed = await request(app)
      .delete(`/api/games/${night.id}/bookings/${booked.body.id}`)
      .set('Cookie', host.cookie)
      .send({ reason: 'по ошибке' })
    expect(removed.status).toBe(200)

    const roster = await request(app).get(`/api/games/${night.id}/bookings`).set('Cookie', host.cookie)
    expect(roster.body.removed).toEqual([
      expect.objectContaining({ id: booked.body.id, userId: player.user.id, reason: 'по ошибке' }),
    ])

    if (occupied) {
      const replacement = await createPlayerSession(app, prisma, { nick: 'Занял место' })
      const added = await book(app, night.id, replacement.cookie)
      expect(added.status).toBe(201)
      expect(added.body.status).toBe('CONFIRMED')
    }

    const restorePath = `/api/games/${night.id}/bookings/${booked.body.id}/restore`
    expect((await request(app).post(restorePath).set('Cookie', player.cookie)).status).toBe(403)
    const restored = await request(app).post(restorePath).set('Cookie', host.cookie)
    expect(restored.status).toBe(200)
    expect(restored.body).toEqual({
      ok: true,
      taken: 1,
      booking: { id: booked.body.id, userId: player.user.id, nick: 'Вернувшийся', status },
    })
    expect((await request(app).post(restorePath).set('Cookie', host.cookie)).status).toBe(404)

    const updatedRoster = await request(app).get(`/api/games/${night.id}/bookings`).set('Cookie', host.cookie)
    expect(updatedRoster.body.bookings).toContainEqual(restored.body.booking)
    expect(updatedRoster.body.removed).toEqual([])
    const playerBookings = await request(app).get('/api/bookings').set('Cookie', player.cookie)
    expect(playerBookings.body).toContainEqual(expect.objectContaining({ id: booked.body.id, status }))

    const row = await prisma.booking.findUnique({ where: { id: booked.body.id } })
    expect(row).toMatchObject({ status, cancelledAt: null, cancellationReason: null })
    expect((await book(app, night.id, player.cookie)).status).toBe(409)
    const notes = await userNotifications(prisma, player.user.id)
    expect(notes.filter((note) => message.test(note.message))).toHaveLength(1)
  })
})
