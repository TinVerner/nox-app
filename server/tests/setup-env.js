import { assertSafeTestDatabaseUrl, DEFAULT_TEST_DATABASE_URL } from './db-guard.js'

// Force test DB before any Prisma / app imports. Do not inherit working-server .env target.
const url = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL
assertSafeTestDatabaseUrl(url, 'TEST_DATABASE_URL/DEFAULT')
process.env.DATABASE_URL = url
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'nox-auth-autotest-secret'
