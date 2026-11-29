/**
 * Independent expected scoring for §4.3 tests.
 * Mirrors live CLASSIC defaults from point-rules/rules.js CLASSIC_RULES,
 * but MUST NOT import app scoring helpers used under test.
 */

/** role + winningSide → base points (CLASSIC live rules). */
export const EXPECTED_CLASSIC_BASE = {
  'CIVILIAN|CITY': 1,
  'CIVILIAN|MAFIA': 0,
  'SHERIFF|CITY': 1.25,
  'SHERIFF|MAFIA': 0,
  'MAFIA|CITY': 0,
  'MAFIA|MAFIA': 1,
  'DON|CITY': 0,
  'DON|MAFIA': 1,
}

export function expectedRound2(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.round((number + Number.EPSILON) * 100) / 100
}

/** Independent bonus validation (same contract as parseExtra). */
export function expectedParseExtra(value) {
  if (value == null || value === '') return { ok: true, value: 0 }
  const text = String(value).trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false }
  const number = expectedRound2(text)
  if (number > 100) return { ok: false }
  return { ok: true, value: number }
}

export function expectedBase(role, winningSide) {
  if (!role || !winningSide) return 0
  const key = `${role}|${winningSide}`
  return Object.prototype.hasOwnProperty.call(EXPECTED_CLASSIC_BASE, key)
    ? EXPECTED_CLASSIC_BASE[key]
    : 0
}

export function expectedLine(attendance, role, winningSide, extraRaw) {
  if (attendance === 'SKIPPED') return { base: 0, extra: 0, total: 0 }
  const extra = expectedParseExtra(extraRaw)
  if (!extra.ok) return { invalidExtra: true }
  const base = expectedBase(role, winningSide)
  return {
    base: expectedRound2(base),
    extra: expectedRound2(extra.value),
    total: expectedRound2(base + extra.value),
  }
}

export function expectedWinRate(wins, games) {
  if (!games) return null
  return Math.round((wins / games) * 1000) / 10
}

export function cityWon(role) {
  return role === 'CIVILIAN' || role === 'SHERIFF'
}

export function mafiaWon(role) {
  return role === 'MAFIA' || role === 'DON'
}

export function expectedRoleWon(role, winningSide) {
  if (winningSide === 'CITY') return cityWon(role)
  if (winningSide === 'MAFIA') return mafiaWon(role)
  return null
}
