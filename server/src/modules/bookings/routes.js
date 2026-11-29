import { Router } from 'express'
import { prisma } from '../../shared/prisma.js'
import { idParam } from '../../shared/input.js'
import { isHost, meOrNull } from '../auth/session.js'
import { lockNight, nightManageBlocked, promoteWaiting, PUBLIC_NIGHT, takenCounts } from '../game-nights/night.js'
import { MIN_CONFIRMED } from '../results/calc.js'
import { scoreOf } from '../results/score.js'
import { bookingMessage, nightLabel, notifyHost } from './notify-host.js'

const WAITLIST_SIZE = 4
const HOST_REMOVED = 'снят ведущим'

const router = Router()

function bookingClosed(night, now = Date.now()) {
  if (!PUBLIC_NIGHT.has(night.status)) return true
  if (nightManageBlocked(night, now)) return true
  return Boolean(night.registrationDeadlineAt && night.registrationDeadlineAt.getTime() < now)
}

router.post('/games/:id/book', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  if (me.role !== 'PLAYER') return res.status(403).json({ error: 'запись только для игроков' })
  const id = idParam(req.params.id)
  if (!id) return res.status(404).json({ error: 'игра не найдена' })
  const outcome = await prisma.$transaction(async (tx) => {
    await lockNight(tx, id)
    const night = await tx.gameNight.findUnique({ where: { id } })
    if (!night) return { httpStatus: 404, error: 'игра не найдена' }
    if (bookingClosed(night)) return { httpStatus: 403, error: 'запись закрыта' }
    const existing = await tx.booking.findUnique({
      where: { gameNightId_userId: { gameNightId: id, userId: me.id } },
    })
    if (existing && existing.status !== 'CANCELLED') return { httpStatus: 409, error: 'уже записана' }
    if (existing?.cancellationReason?.startsWith(HOST_REMOVED)) {
      return { httpStatus: 403, error: 'ведущий снял вас с этого вечера' }
    }
    const confirmed = await tx.booking.count({ where: { gameNightId: id, status: 'CONFIRMED' } })
    let status = 'CONFIRMED'
    if (confirmed >= night.capacity) {
      const waiting = await tx.booking.count({ where: { gameNightId: id, status: 'WAITING' } })
      if (waiting >= WAITLIST_SIZE) return { httpStatus: 409, error: 'лист ожидания полон' }
      status = 'WAITING'
    }
    const booking = existing
      ? await tx.booking.update({
        where: { id: existing.id },
        data: { status, cancelledAt: null, cancellationReason: null },
      })
      : await tx.booking.create({ data: { gameNightId: id, userId: me.id, status } })
    return { night, booking }
  })
  if (outcome.error) return res.status(outcome.httpStatus).json({ error: outcome.error })
  const { night, booking } = outcome
  res.status(201).json(booking)
  const action = booking.status === 'WAITING' ? 'wait' : 'book'
  await notifyHost(night, bookingMessage(action, me.displayName, night))
})

router.get('/bookings', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  const bookings = await prisma.booking.findMany({
    where: { userId: me.id, status: { not: 'CANCELLED' } },
    orderBy: { createdAt: 'desc' },
    include: { night: true },
  })
  const nightIds = bookings.map((booking) => booking.gameNightId)
  const taken = await takenCounts(nightIds)
  const publishedNights = new Set()
  if (nightIds.length) {
    const parties = await prisma.party.findMany({
      where: { gameNightId: { in: nightIds }, status: { in: ['PUBLISHED', 'DONE'] } },
      select: { gameNightId: true },
    })
    for (const party of parties) publishedNights.add(party.gameNightId)
  }
  const played = nightIds.length
    ? await prisma.partyPlayer.findMany({
      where: {
        userId: me.id,
        attendanceStatus: { not: 'SKIPPED' },
        party: { gameNightId: { in: nightIds }, status: { in: ['PUBLISHED', 'DONE'] } },
      },
      include: { party: { select: { gameNightId: true, status: true } } },
    })
    : []
  const pointsByNight = new Map()
  for (const row of played) {
    const key = row.party.gameNightId
    pointsByNight.set(key, (pointsByNight.get(key) || 0) + scoreOf(row))
  }
  const now = Date.now()
  res.json(bookings.map((booking) => {
    const past = nightManageBlocked(booking.night, now) !== null
    const resultsPublished = publishedNights.has(booking.gameNightId)
    return {
      id: booking.id,
      gameId: booking.gameNightId,
      status: booking.status,
      gameStatus: booking.night?.status ?? null,
      title: booking.night?.title ?? null,
      startsAt: booking.night?.startsAt ?? null,
      place: booking.night?.description || '',
      seats: booking.night?.capacity ?? null,
      taken: taken.get(booking.gameNightId) || 0,
      // Меньше 8 подтверждённых — вечер не проводится, результатов не будет.
      held: (taken.get(booking.gameNightId) || 0) >= MIN_CONFIRMED,
      points: pointsByNight.has(booking.gameNightId) ? pointsByNight.get(booking.gameNightId) : null,
      past,
      resultsPublished,
      canCancel: !past,
    }
  }))
})

router.delete('/bookings/:id', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  const id = idParam(req.params.id)
  const found = id ? await prisma.booking.findUnique({ where: { id } }) : null
  if (!found) return res.status(404).json({ error: 'не найдено' })
  if (found.userId !== me.id) return res.status(403).json({ error: 'нельзя' })
  const outcome = await prisma.$transaction(async (tx) => {
    await lockNight(tx, found.gameNightId)
    const booking = await tx.booking.findUnique({ where: { id }, include: { night: true } })
    if (booking.status === 'CANCELLED') return { httpStatus: 409, error: 'запись уже отменена' }
    if (nightManageBlocked(booking.night)) {
      return { httpStatus: 403, error: 'прошедшую запись нельзя отменить' }
    }
    await tx.booking.update({
      where: { id: booking.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: 'отмена игроком' },
    })
    if (booking.status === 'CONFIRMED') await promoteWaiting(tx, booking.night)
    return { booking }
  })
  if (outcome.error) return res.status(outcome.httpStatus).json({ error: outcome.error })
  res.json({ ok: true })
  const { night } = outcome.booking
  await notifyHost(night, bookingMessage('cancel', me.displayName, night))
})

async function nightHasPublishedResults(nightId) {
  const party = await prisma.party.findFirst({
    where: { gameNightId: nightId, status: { in: ['PUBLISHED', 'DONE'] } },
    select: { id: true },
  })
  return Boolean(party)
}

/** HOST: roster for a night (confirmed + waiting). */
router.get('/games/:id/bookings', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const id = idParam(req.params.id)
  const night = id ? await prisma.gameNight.findUnique({ where: { id } }) : null
  if (!night) return res.status(404).json({ error: 'игра не найдена' })
  const bookings = await prisma.booking.findMany({
    where: { gameNightId: id, status: { in: ['CONFIRMED', 'WAITING'] } },
    orderBy: [{ status: 'asc' }, { updatedAt: 'asc' }, { id: 'asc' }],
    include: { user: { select: { id: true, displayName: true } } },
  })
  const removed = await prisma.booking.findMany({
    where: { gameNightId: id, status: 'CANCELLED', cancellationReason: { startsWith: HOST_REMOVED } },
    orderBy: { cancelledAt: 'desc' },
    include: { user: { select: { displayName: true } } },
  })
  const resultsPublished = await nightHasPublishedResults(id)
  const manageBlocked = nightManageBlocked(night)
  const canEditRoster = !manageBlocked && !resultsPublished
  res.json({
    gameId: night.id,
    title: night.title,
    startsAt: night.startsAt,
    seats: night.capacity,
    resultsPublished,
    canEditRoster,
    bookings: bookings.map((row) => ({
      id: row.id,
      userId: row.userId,
      nick: row.user?.displayName || 'игрок',
      status: row.status,
    })),
    // Снятые ведущим: их можно вернуть, иначе сами они записаться уже не смогут.
    removed: removed.map((row) => ({
      id: row.id,
      userId: row.userId,
      nick: row.user?.displayName || 'игрок',
      reason: row.cancellationReason.slice(HOST_REMOVED.length + 2),
    })),
  })
})

/** HOST: remove a confirmed/waiting player from the night roster. */
router.delete('/games/:id/bookings/:bookingId', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const nightId = idParam(req.params.id)
  const bookingId = idParam(req.params.bookingId)
  if (!nightId || !bookingId) return res.status(404).json({ error: 'не найдено' })
  const reason = String(req.body?.reason ?? '').trim()
  if (!reason) return res.status(400).json({ error: 'укажите причину снятия' })
  const found = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { night: true, user: { select: { id: true, displayName: true } } },
  })
  if (!found || found.gameNightId !== nightId) return res.status(404).json({ error: 'не найдено' })
  if (found.status === 'CANCELLED') return res.status(409).json({ error: 'запись уже отменена' })
  const blocked = nightManageBlocked(found.night)
  if (blocked) return res.status(403).json({ error: blocked })
  if (await nightHasPublishedResults(nightId)) {
    return res.status(403).json({ error: 'нельзя снимать после публикации результатов' })
  }
  const cancellationReason = `${HOST_REMOVED}: ${reason}`
  const outcome = await prisma.$transaction(async (tx) => {
    await lockNight(tx, nightId)
    const booking = await tx.booking.findUnique({ where: { id: bookingId }, include: { night: true } })
    if (!booking || booking.gameNightId !== nightId) return { httpStatus: 404, error: 'не найдено' }
    if (booking.status === 'CANCELLED') return { httpStatus: 409, error: 'запись уже отменена' }
    if (nightManageBlocked(booking.night)) {
      return { httpStatus: 403, error: nightManageBlocked(booking.night) }
    }
    await tx.booking.update({
      where: { id: booking.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason },
    })
    if (booking.status === 'CONFIRMED') await promoteWaiting(tx, booking.night)
    return { booking }
  })
  if (outcome.error) return res.status(outcome.httpStatus).json({ error: outcome.error })
  const label = nightLabel(found.night)
  await prisma.notification.create({
    data: {
      userId: found.userId,
      notificationType: 'BOOKING',
      message: `Ведущий снял вас с вечера «${label}». Причина: ${reason}`,
      targetPath: '/bookings',
    },
  })
  const taken = await takenCounts([nightId])
  res.json({
    ok: true,
    gameId: nightId,
    taken: taken.get(nightId) || 0,
    removed: {
      id: found.id,
      userId: found.userId,
      nick: found.user?.displayName || 'игрок',
    },
  })
})
/** HOST: undo a removal so the player can book this night again. */
router.post('/games/:id/bookings/:bookingId/restore', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const nightId = idParam(req.params.id)
  const bookingId = idParam(req.params.bookingId)
  const found = nightId && bookingId
    ? await prisma.booking.findUnique({ where: { id: bookingId }, include: { night: true } })
    : null
  const removedByHost = found?.status === 'CANCELLED' && found.cancellationReason?.startsWith(HOST_REMOVED)
  if (!found || found.gameNightId !== nightId || !removedByHost) return res.status(404).json({ error: 'не найдено' })
  const blocked = nightManageBlocked(found.night)
  if (blocked) return res.status(403).json({ error: blocked })
  // Только снимаем запрет: место игрок занимает сам, обычной записью с проверкой мест.
  await prisma.booking.update({ where: { id: bookingId }, data: { cancellationReason: 'возвращён ведущим' } })
  const label = nightLabel(found.night)
  await prisma.notification.create({
    data: {
      userId: found.userId,
      notificationType: 'BOOKING',
      message: `Ведущий разрешил вам снова записаться на вечер «${label}»`,
      targetPath: '/games',
    },
  })
  res.json({ ok: true })
})

export default router
