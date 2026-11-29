import { Router } from 'express'
import { prisma } from '../../shared/prisma.js'
import { idParam, num } from '../../shared/input.js'
import { isHost, meOrNull } from '../auth/session.js'
import { rebuildRatings } from '../rating/list.js'
import { broadcastGames } from '../../realtime/games-ws.js'
import { lockNight, minskDate, nightCancelBlocked, nightEditBlocked, nightExtras, nightHeld, nightJson, nightScheduleState, nightStarted, parsePrice, PRICE_ERROR, promoteWaiting, PUBLIC_NIGHT, takenCounts } from './night.js'

const router = Router()
// CANCELLED ставит только /cancel (с уведомлениями), DONE вручную запер бы будущий вечер.
const HOST_STATUSES = new Set(['PLANNED', 'DRAFT', 'PUBLISHED', 'OPEN'])
const STATUS_ERROR = 'статус: черновик или опубликован; отмена — кнопкой «Отменить»'

router.get('/games', async (req, res) => {
  const me = await meOrNull(req)
  const staff = isHost(me)
  const items = await prisma.gameNight.findMany({
    orderBy: { startsAt: 'asc' },
  })
  const now = Date.now()
  const visible = staff
    ? items
    : items.filter((night) => {
      if (!PUBLIC_NIGHT.has(night.status)) return false
      if (me?.role === 'PLAYER' && night.startsAt.getTime() <= now) return false
      return true
    })
  const taken = await takenCounts(visible.map((night) => night.id))
  const partyRows = staff && visible.length
    ? await prisma.party.findMany({
      where: { gameNightId: { in: visible.map((night) => night.id) } },
      select: { gameNightId: true, status: true },
    })
    : []
  const resultsStatus = new Map()
  for (const row of partyRows) {
    const published = row.status === 'PUBLISHED' || row.status === 'DONE'
    const current = resultsStatus.get(row.gameNightId)
    if (current === 'DRAFT') continue
    if (!published) resultsStatus.set(row.gameNightId, 'DRAFT')
    else if (!current) resultsStatus.set(row.gameNightId, 'PUBLISHED')
  }
  res.json(visible.map((night) => {
    const count = taken.get(night.id) || 0
    const json = nightJson(night, count)
    if (staff) {
      const results = resultsStatus.get(night.id) || null
      const started = nightStarted(night, now)
      json.resultsStatus = results
      json.held = nightHeld(count, started)
      // scheduleState — расписание/итог, не DB publish status (PUBLISHED ≠ «ещё открыт»).
      json.scheduleState = nightScheduleState(night, { resultsStatus: results, taken: count, now })
    }
    return json
  }))
})

router.post('/games', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const title = String(req.body.title || '').trim()
  const startsAt = minskDate(req.body.startsAt)
  const endsAt = minskDate(req.body.endsAt)
  const description = String(req.body.description ?? req.body.place ?? '').trim()
  const capacity = Number(req.body.capacity ?? req.body.seats)
  if (!title || !startsAt || Number.isNaN(startsAt.getTime()) || !endsAt || Number.isNaN(endsAt.getTime()) || !Number.isInteger(capacity) || capacity < 1) {
    return res.status(400).json({ error: 'нужны название, начало, конец и число мест' })
  }
  if (endsAt.getTime() <= startsAt.getTime()) {
    return res.status(400).json({ error: 'конец должен быть позже начала' })
  }
  const status = req.body.status || 'PLANNED'
  if (!HOST_STATUSES.has(status)) return res.status(400).json({ error: STATUS_ERROR })
  const price = parsePrice(req.body.price)
  if (price === null) return res.status(400).json({ error: PRICE_ERROR })
  const item = await prisma.gameNight.create({
    data: {
      hostId: me.id,
      title,
      startsAt,
      endsAt,
      description,
      capacity,
      price,
      format: req.body.format || req.body.kind || 'CLASSIC',
      status,
      ...nightExtras(req.body),
    },
  })
  res.status(201).json(nightJson(item, 0))
})

router.patch('/games/:id', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const id = idParam(req.params.id)
  const night = id ? await prisma.gameNight.findUnique({ where: { id } }) : null
  if (!night) return res.status(404).json({ error: 'игра не найдена' })
  const blocked = nightEditBlocked(night)
  if (blocked) return res.status(409).json({ error: blocked })
  const data = {}
  if (req.body.title !== undefined) {
    data.title = String(req.body.title ?? '').trim()
    if (!data.title) return res.status(400).json({ error: 'нужно название' })
  }
  if (req.body.startsAt !== undefined) data.startsAt = minskDate(req.body.startsAt)
  if (req.body.endsAt !== undefined) data.endsAt = minskDate(req.body.endsAt)
  if ((data.startsAt && Number.isNaN(data.startsAt.getTime())) || (req.body.endsAt !== undefined && (!data.endsAt || Number.isNaN(data.endsAt.getTime())))) {
    return res.status(400).json({ error: 'нужны время начала и конца' })
  }
  const nextStart = data.startsAt || night.startsAt
  const nextEnd = data.endsAt === undefined ? night.endsAt : data.endsAt
  if (nextStart && nextEnd && nextEnd.getTime() <= nextStart.getTime()) {
    return res.status(400).json({ error: 'конец должен быть позже начала' })
  }
  if (req.body.seats !== undefined || req.body.capacity !== undefined) {
    data.capacity = Number(req.body.capacity ?? req.body.seats)
    if (!Number.isInteger(data.capacity) || data.capacity < 1) {
      return res.status(400).json({ error: 'число мест — целое от 1' })
    }
  }
  if (req.body.kind !== undefined || req.body.format !== undefined) {
    data.format = String(req.body.format || req.body.kind || '').trim() || 'CLASSIC'
  }
  if (req.body.status !== undefined) {
    if (!HOST_STATUSES.has(req.body.status)) return res.status(400).json({ error: STATUS_ERROR })
    data.status = req.body.status
  }
  if (req.body.price !== undefined) {
    data.price = parsePrice(req.body.price)
    if (data.price === null) return res.status(400).json({ error: PRICE_ERROR })
  }
  Object.assign(data, nightExtras(req.body))
  const outcome = await prisma.$transaction(async (tx) => {
    await lockNight(tx, id)
    if (data.price !== undefined) {
      // Записавшиеся видели одну цену — после первой брони её не меняем.
      const current = await tx.gameNight.findUnique({ where: { id }, select: { price: true } })
      const booked = await tx.booking.count({ where: { gameNightId: id, status: { in: ['CONFIRMED', 'WAITING'] } } })
      if (booked && num(current.price) !== data.price) return { error: 'цену можно менять, пока никто не записан' }
    }
    if (data.capacity !== undefined) {
      const confirmed = await tx.booking.count({ where: { gameNightId: id, status: 'CONFIRMED' } })
      if (data.capacity < confirmed) return { error: `уже записано ${confirmed} — мест не может быть меньше` }
    }
    const item = await tx.gameNight.update({ where: { id }, data })
    await promoteWaiting(tx, item)
    return { item }
  })
  if (outcome.error) return res.status(409).json({ error: outcome.error })
  const taken = await takenCounts([id])
  res.json(nightJson(outcome.item, taken.get(id) || 0))
})

router.post('/games/:id/cancel', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const id = idParam(req.params.id)
  const night = id ? await prisma.gameNight.findUnique({ where: { id } }) : null
  if (!night) return res.status(404).json({ error: 'игра не найдена' })
  const blocked = nightCancelBlocked(night)
  if (blocked) return res.status(409).json({ error: blocked })
  const updated = await prisma.gameNight.update({ where: { id }, data: { status: 'CANCELLED' } })
  const bookings = await prisma.booking.findMany({
    where: { gameNightId: id, status: { in: ['CONFIRMED', 'WAITING'] } },
    select: { userId: true },
  })
  const when = night.startsAt
    ? new Date(night.startsAt).toLocaleString('ru-RU', {
      timeZone: 'Europe/Minsk',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
    : null
  const label = when ? `${night.title} (${when})` : night.title
  const cancelMessage = `Вечер «${label}» отменён ведущим. Ваша запись больше не действует.`
  if (bookings.length) {
    await prisma.notification.createMany({
      data: bookings.map((booking) => ({
        userId: booking.userId,
        notificationType: 'NIGHT',
        message: cancelMessage,
        targetPath: '/notices',
      })),
    })
  }
  broadcastGames(cancelMessage)
  const taken = await takenCounts([id])
  res.json(nightJson(updated, taken.get(id) || 0))
})

/** Hard-delete night + parties/bookings so it leaves schedule, Сыгранные and rating. */
router.delete('/games/:id', async (req, res) => {
  const me = await meOrNull(req)
  if (!isHost(me)) return res.status(403).json({ error: 'только ведущий' })
  const id = idParam(req.params.id)
  const night = id ? await prisma.gameNight.findUnique({ where: { id } }) : null
  if (!night) return res.status(404).json({ error: 'игра не найдена' })
  const start = night.startsAt instanceof Date ? night.startsAt.getTime() : new Date(night.startsAt).getTime()
  const started = !Number.isNaN(start) && start <= Date.now()
  if (!started && night.status !== 'CANCELLED') {
    return res.status(409).json({ error: 'сначала отмените будущий вечер или дождитесь начала' })
  }
  await prisma.$transaction(async (tx) => {
    const parties = await tx.party.findMany({ where: { gameNightId: id }, select: { id: true } })
    const partyIds = parties.map((party) => party.id)
    if (partyIds.length) {
      await tx.partyPlayer.deleteMany({ where: { partyId: { in: partyIds } } })
      await tx.party.deleteMany({ where: { id: { in: partyIds } } })
    }
    const bookings = await tx.booking.findMany({ where: { gameNightId: id }, select: { id: true } })
    const bookingIds = bookings.map((booking) => booking.id)
    if (bookingIds.length) {
      await tx.booking.deleteMany({ where: { id: { in: bookingIds } } })
    }
    await tx.gameNight.delete({ where: { id } })
  })
  await rebuildRatings()
  res.json({ ok: true, id })
})

export default router
