/**
 * Ensures dedicated Postgres DB `nox_test` exists and migrations are applied.
 * Never targets the working DB `nox`.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { existsSync } from 'node:fs'
import {
  DEFAULT_TEST_DATABASE_URL,
  assertSafeTestDatabaseUrl,
  databaseNameFromUrl,
} from './db-guard.js'

const url = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL
const dbName = assertSafeTestDatabaseUrl(url, 'TEST_DATABASE_URL')
const adminUrl = url.replace(/\/[^/]+$/, '/postgres')

function run(cmd, args, env) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) process.exit(result.status || 1)
}

console.log(`[prepare-test-db] Ensuring database "${dbName}" exists…`)

// Create DB via docker exec when container is available; otherwise assume URL is reachable.
const createSql = `SELECT 'CREATE DATABASE ${dbName} OWNER nox' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${dbName}')\\gexec`
const docker = spawnSync(
  'docker',
  ['exec', 'nox-db', 'psql', '-U', 'nox', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', createSql],
  { encoding: 'utf8', shell: process.platform === 'win32' },
)
if (docker.status !== 0) {
  console.warn(
    '[prepare-test-db] docker exec nox-db failed; skipping create step. ' +
      `Ensure DB "${dbName}" already exists. (${docker.stderr || docker.stdout || docker.error})`,
  )
} else {
  console.log(docker.stdout || '[prepare-test-db] create step ok')
}

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
console.log(`[prepare-test-db] prisma migrate deploy → ${databaseNameFromUrl(url)}`)
process.chdir(serverRoot)
// Без установленных зависимостей npx скачал бы последнюю Prisma (8.x) вместо 6.19.3 из lock-файла.
if (!existsSync(path.join(serverRoot, 'node_modules', 'prisma', 'package.json'))) {
  console.error('[prepare-test-db] Prisma не установлена: сначала выполните npm install в server/')
  process.exit(1)
}
run('npx', ['--no-install', 'prisma', 'migrate', 'deploy'], {
  DATABASE_URL: url,
  // Avoid accidental use of working .env target if something clears env
  TEST_DATABASE_URL: url,
})
console.log('[prepare-test-db] prisma generate (sync client with schema)')
run('npx', ['--no-install', 'prisma', 'generate'], {
  DATABASE_URL: url,
  TEST_DATABASE_URL: url,
})

console.log('[prepare-test-db] Done. Admin URL was not used for migrate:', adminUrl.replace(/:[^:@/]+@/, ':***@'))
