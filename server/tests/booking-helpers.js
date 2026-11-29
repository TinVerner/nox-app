import request from 'supertest'
import {
  VALID_PASSWORD,
  cookieFromResponse,
  createTestUser,
  sessionCookieHeader,
  uniqueEmail,
} from './auth-helpers.js'

export { VALID_PASSWORD, cookieFromResponse, sessionCookieHeader, uniqueEmail }

/** Future start time (Minsk-friendly absolute Date). */
export function hoursFromNow(hours) {
  return new Date(Date.now() + hours * 60 * 60 * 1000)
}

export function hoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000)
}

export async function loginAs(app, email, password = VALID_PASSWORD) {
  const res = await request(app).post('/api/login').send({ email, password })
  if (res.status !== 200) {
    throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`)
  }
  const sid = cookieFromResponse(res)
  if (!sid) throw new Error(`login for ${email} returned no nox.sid cookie`)
  return { user: res.body, cookie: sessionCookieHeader(sid), sid }
}

export async function createPlayerSession(app, prisma, { nick } = {}) {
  const user = await createTestUser(prisma, { nick: nick || 'Игрок', role: 'PLAYER' })
  const session = await loginAs(app, user.email)
  return { user, ...session }
}

export async function createHostSession(app, prisma, { nick } = {}) {
  const user = await createTestUser(prisma, { nick: nick || 'Ведущий', role: 'HOST' })
  const session = await loginAs(app, user.email)
  return { user, ...session }
}

export async function createAdminSession(app, prisma, { nick } = {}) {
  const user = await createTestUser(prisma, { nick: nick || 'Админ', role: 'ADMIN' })
  const session = await loginAs(app, user.email)
  return { user, ...session }
}

export async function createPublishedNight(prisma, {
  hostId,
  capacity = 2,
  title = 'Автотест-вечер',
  status = 'PUBLISHED',
  format = 'Классика',
  startsAt = hoursFromNow(48),
  registrationDeadlineAt = null,
  description = 'Тестовая площадка',
} = {}) {
  return prisma.gameNight.create({
    data: {
      hostId,
      format,
      title,
      description,
      startsAt,
      registrationDeadlineAt,
      capacity,
      status,
    },
  })
}

export async function hostNotifications(prisma, hostId) {
  return prisma.notification.findMany({
    where: { userId: hostId, notificationType: 'BOOKING' },
    orderBy: { id: 'asc' },
  })
}

/** notifyHost runs after res.json — poll briefly so assertions see async writes. */
export async function waitForHostNotifications(prisma, hostId, minCount, timeoutMs = 3000) {
  const started = Date.now()
  let notes = await hostNotifications(prisma, hostId)
  while (notes.length < minCount && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    notes = await hostNotifications(prisma, hostId)
  }
  return notes
}

export async function userNotifications(prisma, userId) {
  return prisma.notification.findMany({
    where: { userId, notificationType: 'BOOKING' },
    orderBy: { id: 'asc' },
  })
}

export function book(app, nightId, cookie) {
  return request(app).post(`/api/games/${nightId}/book`).set('Cookie', cookie)
}

export function cancelBooking(app, bookingId, cookie) {
  return request(app).delete(`/api/bookings/${bookingId}`).set('Cookie', cookie)
}
