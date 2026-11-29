import bcrypt from 'bcryptjs'
import { assertConnectedToSafeTestDb } from './db-guard.js'

export const VALID_PASSWORD = 'Secret1!'
export const TEST_EMAIL_DOMAIN = 'nox-autotest.local'
export const TEST_EMAIL_PREFIX = 'autotest+'

export function uniqueEmail(label = 'user') {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return `${TEST_EMAIL_PREFIX}${label}-${stamp}@${TEST_EMAIL_DOMAIN}`
}

export function cookieFromResponse(res, name = 'nox.sid') {
  const raw = res.headers['set-cookie']
  if (!raw) return ''
  const list = Array.isArray(raw) ? raw : [raw]
  for (const item of list) {
    const part = String(item).split(';')[0]
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const key = part.slice(0, eq)
    if (key === name) return part.slice(eq + 1)
  }
  return ''
}

export function sessionCookieHeader(sid) {
  return `nox.sid=${sid}`
}

/**
 * Deletes autotest users and related rows (nights, bookings, notifications, news).
 * Guarded against the working DB.
 */
export async function cleanupAutotestUsers(prisma) {
  await assertConnectedToSafeTestDb(prisma)
  const users = await prisma.user.findMany({
    where: { email: { startsWith: TEST_EMAIL_PREFIX, mode: 'insensitive' } },
    select: { id: true },
  })
  const ids = users.map((u) => u.id)
  if (!ids.length) return

  const nights = await prisma.gameNight.findMany({
    where: { hostId: { in: ids } },
    select: { id: true },
  })
  const nightIds = nights.map((n) => n.id)

  if (nightIds.length) {
    await prisma.partyPlayer.deleteMany({ where: { party: { gameNightId: { in: nightIds } } } })
    await prisma.party.deleteMany({ where: { gameNightId: { in: nightIds } } })
    await prisma.booking.deleteMany({ where: { gameNightId: { in: nightIds } } })
    await prisma.gameNight.deleteMany({ where: { id: { in: nightIds } } })
  }

  await prisma.booking.deleteMany({ where: { userId: { in: ids } } })
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } })
  await prisma.reaction.deleteMany({ where: { userId: { in: ids } } })
  await prisma.comment.deleteMany({ where: { userId: { in: ids } } })
  await prisma.newsPost.deleteMany({ where: { authorId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
}

/** Create user with known password (any role). Does not open a session. */
export async function createTestUser(prisma, { nick, role = 'PLAYER', email } = {}) {
  const resolvedEmail = email || uniqueEmail(role.toLowerCase())
  const passwordHash = await bcrypt.hash(VALID_PASSWORD, 10)
  return prisma.user.create({
    data: {
      email: resolvedEmail,
      passwordHash,
      displayName: nick || `Auto ${role}`,
      role,
      status: 'ACTIVE',
    },
  })
}
