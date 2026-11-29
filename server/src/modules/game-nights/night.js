import { prisma } from '../../shared/prisma.js'
import { num } from '../../shared/input.js'
import { MIN_CONFIRMED } from '../results/calc.js'

export const PUBLIC_NIGHT = new Set(['PUBLISHED', 'OPEN'])

export function minskDate(value) {
  if (!value) return null
  const text = String(value).trim()
  if (!text) return null
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) return new Date(text)
  const withSeconds = text.length === 16 ? `${text}:00` : text
  return new Date(`${withSeconds}+03:00`)
}

function nightTime(value) {
  if (value == null) return NaN
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

/** Вечер уже начался (Europe/Minsk wall times stored as UTC instants). */
export function nightStarted(night, now = Date.now()) {
  const start = nightTime(night?.startsAt)
  return !Number.isNaN(start) && start <= now
}

/**
 * Расписание окончено: endsAt прошёл, либо endsAt нет, но старт уже был.
 * Нужен для UI: PUBLISHED в БД — статус публикации, не «ещё идёт».
 */
export function nightEnded(night, now = Date.now()) {
  if (!nightStarted(night, now)) return false
  if (!night?.endsAt) return true
  const end = nightTime(night.endsAt)
  return !Number.isNaN(end) && end <= now
}

/** null до старта; после — хватает ли подтверждённых для проведения (≥ MIN_CONFIRMED). */
export function nightHeld(taken, started) {
  if (!started) return null
  return (taken || 0) >= MIN_CONFIRMED
}

/**
 * Код состояния для карточки расписания (не путать с game_nights.status).
 * CANCELLED | UPCOMING | LIVE | COMPLETED | NO_GAMES
 */
export function nightScheduleState(night, { resultsStatus = null, taken = 0, now = Date.now() } = {}) {
  if (!night) return 'UPCOMING'
  if (night.status === 'CANCELLED') return 'CANCELLED'
  if (night.status === 'DONE') return 'COMPLETED'
  const started = nightStarted(night, now)
  const ended = nightEnded(night, now)
  const hasParties = resultsStatus === 'PUBLISHED' || resultsStatus === 'DRAFT'
  if (hasParties) return 'COMPLETED'
  const held = nightHeld(taken, started)
  if (ended || held === false) return 'NO_GAMES'
  if (started) return 'LIVE'
  return 'UPCOMING'
}

/** null — можно править/отменить; иначе текст ошибки для API */
export function nightManageBlocked(night, now = Date.now()) {
  if (!night) return 'игра не найдена'
  if (night.status === 'CANCELLED') return 'вечер уже отменён'
  if (night.status === 'DONE') return 'вечер уже завершён'
  const start = night.startsAt instanceof Date ? night.startsAt.getTime() : new Date(night.startsAt).getTime()
  if (Number.isNaN(start) || start <= now) return 'вечер уже начался'
  return null
}

/** null — можно отменить; иначе текст ошибки для API */
export function nightCancelBlocked(night, now = Date.now()) {
  return nightManageBlocked(night, now)
}

/** null — можно править; иначе текст ошибки для API */
export function nightEditBlocked(night, now = Date.now()) {
  return nightManageBlocked(night, now)
}

export function nightJson(night, taken = 0) {
  return {
    id: night.id,
    title: night.title,
    startsAt: night.startsAt,
    endsAt: night.endsAt,
    place: night.description || '',
    description: night.description || '',
    registrationDeadlineAt: night.registrationDeadlineAt,
    seats: night.capacity,
    capacity: night.capacity,
    status: night.status,
    kind: night.format,
    format: night.format,
    price: num(night.price),
    hostId: night.hostId,
    taken,
  }
}

export const PRICE_ERROR = 'цена — от 0 до 9999.99 BYN'

/** Цена в BYN: пусто → 0 (бесплатно); число 0–9999.99 с сотыми; иначе null. */
export function parsePrice(value) {
  if (value == null || value === '') return 0
  const text = String(value).trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const price = Number(text)
  return price < 10000 ? price : null
}

export function nightExtras(body) {
  const data = {}
  if (body.description !== undefined || body.place !== undefined) {
    data.description = String(body.description ?? body.place ?? '')
  }
  if (body.registrationDeadlineAt !== undefined) {
    data.registrationDeadlineAt = body.registrationDeadlineAt ? minskDate(body.registrationDeadlineAt) : null
  }
  if (body.endsAt !== undefined) data.endsAt = minskDate(body.endsAt)
  return data
}

export async function takenCounts(nightIds) {
  const ids = [...new Set(nightIds.filter(Boolean))]
  const map = new Map(ids.map((id) => [id, 0]))
  if (!ids.length) return map
  const bookings = await prisma.booking.findMany({
    where: { status: 'CONFIRMED', gameNightId: { in: ids } },
    select: { gameNightId: true, userId: true },
  })
  const people = new Map()
  for (const booking of bookings) {
    if (!people.has(booking.gameNightId)) people.set(booking.gameNightId, new Set())
    people.get(booking.gameNightId).add(booking.userId)
  }
  for (const [id, set] of people) map.set(id, set.size)
  return map
}

// Строка вечера блокируется до конца транзакции: параллельные записи, отмены и правки
// вечера идут по очереди, поэтому мест не бывает больше, чем capacity.
export function lockNight(tx, nightId) {
  return tx.$queryRaw`SELECT id FROM game_nights WHERE id = ${nightId} FOR UPDATE`
}

// Свободные места получают те, кто дольше всех ждёт; каждому приходит уведомление.
export async function promoteWaiting(tx, night) {
  const confirmed = await tx.booking.count({ where: { gameNightId: night.id, status: 'CONFIRMED' } })
  const free = night.capacity - confirmed
  if (free <= 0) return
  const waiting = await tx.booking.findMany({
    where: { gameNightId: night.id, status: 'WAITING' },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: free,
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
  const label = when ? `${night.title} (${when})` : (night.title || 'вечер')
  for (const row of waiting) {
    await tx.booking.update({ where: { id: row.id }, data: { status: 'CONFIRMED' } })
    await tx.notification.create({
      data: {
        userId: row.userId,
        notificationType: 'BOOKING',
        message: `Место освободилось: вы переведены из листа ожидания и записаны на «${label}»`,
        targetPath: '/bookings',
      },
    })
  }
}
