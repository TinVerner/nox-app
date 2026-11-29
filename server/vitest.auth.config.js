import { defineConfig } from 'vitest/config'
import { DEFAULT_TEST_DATABASE_URL } from './tests/db-guard.js'

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup-env.js'],
    include: ['tests/auth.api.test.js'],
    fileParallelism: false,
    pool: 'forks',
    poolOptions: {
      forks: { singleFork: true },
    },
    reporters: ['verbose'],
    // Force test DB even if server/.env points at working `nox`.
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL,
      SESSION_SECRET: process.env.SESSION_SECRET || 'nox-auth-autotest-secret',
    },
  },
})
