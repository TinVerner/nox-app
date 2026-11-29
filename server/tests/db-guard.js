/**
 * Safety guards so auth autotests never wipe or mutate the working DB (`nox`).
 * Allowed DB name is exactly `nox_test` (override via TEST_DATABASE_URL only if pathname ends with `_test`).
 */

const FORBIDDEN_DB_NAMES = new Set(['nox', 'postgres', 'template0', 'template1'])

export const DEFAULT_TEST_DATABASE_URL =
  'postgresql://nox:NoxClub2026@localhost:5432/nox_test'

export function databaseNameFromUrl(databaseUrl) {
  if (!databaseUrl || typeof databaseUrl !== 'string') {
    throw new Error('DATABASE_URL is missing')
  }
  let pathname
  try {
    pathname = new URL(databaseUrl).pathname
  } catch {
    throw new Error(`DATABASE_URL is not a valid URL: ${databaseUrl}`)
  }
  const name = decodeURIComponent(pathname.replace(/^\//, '')).split('/')[0]
  if (!name) throw new Error(`DATABASE_URL has no database name: ${databaseUrl}`)
  return name
}

export function assertSafeTestDatabaseUrl(databaseUrl, label = 'DATABASE_URL') {
  const name = databaseNameFromUrl(databaseUrl)
  if (FORBIDDEN_DB_NAMES.has(name)) {
    throw new Error(
      `[db-guard] Refusing to use working/system database "${name}" via ${label}. ` +
        `Auth autotests must use a dedicated test DB (expected: nox_test).`,
    )
  }
  if (name !== 'nox_test' && !name.endsWith('_test')) {
    throw new Error(
      `[db-guard] Refusing database "${name}" via ${label}. ` +
        `Name must be "nox_test" or end with "_test".`,
    )
  }
  return name
}

export async function assertConnectedToSafeTestDb(prisma) {
  const rows = await prisma.$queryRaw`SELECT current_database() AS name`
  const name = rows?.[0]?.name
  if (!name || FORBIDDEN_DB_NAMES.has(name) || (name !== 'nox_test' && !String(name).endsWith('_test'))) {
    throw new Error(
      `[db-guard] Connected database is "${name}", not a safe test DB. Aborting wipe/cleanup.`,
    )
  }
  return name
}
