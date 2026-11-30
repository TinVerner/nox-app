import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { prisma } from '../src/shared/prisma.js'
import { assertConnectedToSafeTestDb } from './db-guard.js'
import {
  VALID_PASSWORD,
  cleanupAutotestUsers,
  cookieFromResponse,
  sessionCookieHeader,
  uniqueEmail,
} from './auth-helpers.js'

const PASSWORD_RULE_ERROR =
  'Пароль не соответствует требованиям: минимум 8 символов, цифра, заглавная буква и спецсимвол'

describe('Auth API — регистрация и вход (§4.1)', () => {
  const app = createApp()

  beforeAll(async () => {
    await assertConnectedToSafeTestDb(prisma)
  })

  beforeEach(async () => {
    await cleanupAutotestUsers(prisma)
  })

  afterAll(async () => {
    await cleanupAutotestUsers(prisma)
    await prisma.$disconnect()
  })

  it('1. успешная регистрация с валидными данными', async () => {
    const email = uniqueEmail('reg-ok')
    const res = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Тестовый Игрок',
    })

    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      email,
      nick: 'Тестовый Игрок',
      role: 'PLAYER',
    })
    expect(res.body.id).toBeTypeOf('number')

    const row = await prisma.user.findUnique({ where: { email } })
    expect(row).not.toBeNull()
    expect(row.displayName).toBe('Тестовый Игрок')
    expect(row.passwordHash).toBeTruthy()
    expect(row.passwordHash).not.toBe(VALID_PASSWORD)
  })

  it('2. отклонение при отсутствии обязательных полей', async () => {
    const email = uniqueEmail('missing')

    const noEmail = await request(app).post('/api/register').send({
      password: VALID_PASSWORD,
      nick: 'Nick',
    })
    expect(noEmail.status).toBe(400)
    expect(noEmail.body.error).toMatch(/обязательны/i)

    const noPassword = await request(app).post('/api/register').send({
      email,
      nick: 'Nick',
    })
    expect(noPassword.status).toBe(400)
    expect(noPassword.body.error).toMatch(/обязательны/i)

    const noNick = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
    })
    expect(noNick.status).toBe(400)
    expect(noNick.body.error).toMatch(/обязательны/i)

    const count = await prisma.user.count({ where: { email } })
    expect(count).toBe(0)
  })

  describe('3. отклонение пароля — каждое требование отдельно', () => {
    it('3a. слишком короткий пароль (< 8)', async () => {
      const res = await request(app).post('/api/register').send({
        email: uniqueEmail('pw-short'),
        password: 'Ab1!xyz', // 7 символов, есть цифра/заглавная/спец
        nick: 'Nick',
      })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(PASSWORD_RULE_ERROR)
    })

    it('3b. нет цифры', async () => {
      const res = await request(app).post('/api/register').send({
        email: uniqueEmail('pw-digit'),
        password: 'Abcdefgh!',
        nick: 'Nick',
      })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(PASSWORD_RULE_ERROR)
    })

    it('3c. нет заглавной буквы', async () => {
      const res = await request(app).post('/api/register').send({
        email: uniqueEmail('pw-upper'),
        password: 'abcdefg1!',
        nick: 'Nick',
      })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(PASSWORD_RULE_ERROR)
    })

    it('3d. нет спецсимвола', async () => {
      const res = await request(app).post('/api/register').send({
        email: uniqueEmail('pw-special'),
        password: 'Abcdefg1',
        nick: 'Nick',
      })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(PASSWORD_RULE_ERROR)
    })
  })

  it('4. отклонение дубликата email, в т.ч. с другим регистром', async () => {
    const email = uniqueEmail('dup')
    const first = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'First',
    })
    expect(first.status).toBe(201)

    const same = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Second',
    })
    expect(same.status).toBe(409)
    expect(same.body.error).toMatch(/занят/i)

    const mixedCase = await request(app).post('/api/register').send({
      email: email.toUpperCase(),
      password: VALID_PASSWORD,
      nick: 'Third',
    })
    expect(mixedCase.status).toBe(409)
    expect(mixedCase.body.error).toMatch(/занят/i)
  })

  it('5. нормализация email: trim и lowercase при регистрации', async () => {
    // Prefix kept so cleanupAutotestUsers can find the row.
    const messyEmail = `  AUTOTEST+NormCase-${Date.now()}@NOX-AUTOTEST.LOCAL  `
    const normalized = messyEmail.trim().toLowerCase()

    const res = await request(app).post('/api/register').send({
      email: messyEmail,
      password: VALID_PASSWORD,
      nick: '  Trim Nick  ',
    })
    expect(res.status).toBe(201)
    expect(res.body.email).toBe(normalized)
    expect(res.body.nick).toBe('Trim Nick')

    const row = await prisma.user.findUnique({ where: { email: normalized } })
    expect(row).not.toBeNull()
    expect(row.email).toBe(normalized)
  })

  it('6. успешный вход создаёт сессию в БД и cookie nox.sid', async () => {
    const email = uniqueEmail('login-ok')
    await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Login Ok',
    })

    const res = await request(app).post('/api/login').send({
      email,
      password: VALID_PASSWORD,
    })
    expect(res.status).toBe(200)
    expect(res.body.email).toBe(email)

    const sid = cookieFromResponse(res)
    expect(sid).toBeTruthy()
    expect(String(res.headers['set-cookie']).toLowerCase()).toContain('httponly')

    const session = await prisma.session.findUnique({ where: { id: decodeURIComponent(sid) } })
    expect(session).not.toBeNull()
    expect(session.userId).toBe(res.body.id)
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now())

    const me = await request(app)
      .get('/api/me')
      .set('Cookie', sessionCookieHeader(sid))
    expect(me.status).toBe(200)
    expect(me.body.email).toBe(email)
    expect(me.body.bonus).toBe(0)
  })

  it('7. вход с email в другом регистре и с пробелами вокруг', async () => {
    const email = uniqueEmail('case-space')
    await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Case Space',
    })

    const res = await request(app).post('/api/login').send({
      email: `  ${email.toUpperCase()}  `,
      password: VALID_PASSWORD,
    })
    expect(res.status).toBe(200)
    expect(res.body.email).toBe(email)
    expect(cookieFromResponse(res)).toBeTruthy()
  })

  it('8. отклонение неверного пароля и неизвестного email', async () => {
    const email = uniqueEmail('bad-creds')
    await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Bad Creds',
    })

    const wrongPassword = await request(app).post('/api/login').send({
      email,
      password: 'WrongPass1!',
    })
    expect(wrongPassword.status).toBe(401)
    expect(wrongPassword.body.error).toMatch(/неверный email или пароль/i)
    expect(cookieFromResponse(wrongPassword)).toBe('')

    const unknown = await request(app).post('/api/login').send({
      email: uniqueEmail('unknown'),
      password: VALID_PASSWORD,
    })
    expect(unknown.status).toBe(401)
    expect(unknown.body.error).toMatch(/неверный email или пароль/i)
  })

  it('9. заблокированный пользователь не может войти', async () => {
    const email = uniqueEmail('blocked-login')
    const reg = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Blocked Login',
    })
    expect(reg.status).toBe(201)

    await prisma.user.update({
      where: { id: reg.body.id },
      data: { status: 'BLOCKED' },
    })

    const res = await request(app).post('/api/login').send({
      email,
      password: VALID_PASSWORD,
    })
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/заблокирован/i)
    expect(cookieFromResponse(res)).toBe('')
  })

  it('10. заблокированный пользователь с существующей сессией лишён доступа', async () => {
    const email = uniqueEmail('blocked-session')
    const reg = await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Blocked Session',
    })

    const login = await request(app).post('/api/login').send({
      email,
      password: VALID_PASSWORD,
    })
    expect(login.status).toBe(200)
    const sid = cookieFromResponse(login)
    expect(sid).toBeTruthy()

    const before = await request(app).get('/api/me').set('Cookie', sessionCookieHeader(sid))
    expect(before.status).toBe(200)

    await prisma.user.update({
      where: { id: reg.body.id },
      data: { status: 'BLOCKED' },
    })

    const after = await request(app).get('/api/me').set('Cookie', sessionCookieHeader(sid))
    expect(after.status).toBe(401)
    expect(after.body.error).toMatch(/не вошла/i)

    // Сессия в БД может ещё существовать, но meOrNull отказывает BLOCKED.
    const sessionStill = await prisma.session.findUnique({
      where: { id: decodeURIComponent(sid) },
    })
    expect(sessionStill).not.toBeNull()
  })

  it('11. logout завершает сессию; cookie нельзя переиспользовать', async () => {
    const email = uniqueEmail('logout')
    await request(app).post('/api/register').send({
      email,
      password: VALID_PASSWORD,
      nick: 'Logout User',
    })

    const login = await request(app).post('/api/login').send({
      email,
      password: VALID_PASSWORD,
    })
    const sid = cookieFromResponse(login)
    expect(sid).toBeTruthy()

    const logout = await request(app)
      .post('/api/logout')
      .set('Cookie', sessionCookieHeader(sid))
    expect(logout.status).toBe(200)
    expect(logout.body).toEqual({ ok: true })
    expect(String(logout.headers['set-cookie'] || '')).toMatch(/nox\.sid=.*Max-Age=0/i)

    const gone = await prisma.session.findUnique({ where: { id: decodeURIComponent(sid) } })
    expect(gone).toBeNull()

    const reuse = await request(app).get('/api/me').set('Cookie', sessionCookieHeader(sid))
    expect(reuse.status).toBe(401)
  })

  it('12. ник из пробелов или длиннее 100 символов отклоняется', async () => {
    const blank = await request(app).post('/api/register').send({
      email: uniqueEmail('blank-nick'),
      password: VALID_PASSWORD,
      nick: '   ',
    })
    expect(blank.status).toBe(400)

    const long = await request(app).post('/api/register').send({
      email: uniqueEmail('long-nick'),
      password: VALID_PASSWORD,
      nick: 'я'.repeat(101),
    })
    expect(long.status).toBe(400)
    expect(long.body.error).toMatch(/ник/i)
  })
})
