import { prisma } from '../../shared/prisma.js'

const CLASSIC_RULES = [
  ['CIVILIAN', 'CITY', 1],
  ['CIVILIAN', 'MAFIA', 0],
  ['SHERIFF', 'CITY', 1.25],
  ['SHERIFF', 'MAFIA', 0],
  ['MAFIA', 'CITY', 0],
  ['MAFIA', 'MAFIA', 1],
  ['DON', 'CITY', 0],
  ['DON', 'MAFIA', 1],
]

const LEGACY_CLASSIC = {
  'Мирный|Победа': ['CIVILIAN', 'CITY'],
  'Мирный|Поражение': ['CIVILIAN', 'MAFIA'],
  'Мафия|Победа': ['MAFIA', 'MAFIA'],
  'Мафия|Поражение': ['MAFIA', 'CITY'],
  'Шериф|Победа': ['SHERIFF', 'CITY'],
  'Шериф|Поражение': ['SHERIFF', 'MAFIA'],
  'Дон|Победа': ['DON', 'MAFIA'],
  'Дон|Поражение': ['DON', 'CITY'],
}

// Вызывается один раз при старте сервера, не на каждый запрос: иначе правило,
// которое ведущий удалил или переименовал, тут же создавалось бы заново.
export async function alignClassicRules() {
  if ((await prisma.pointRule.count()) === 0) {
    await prisma.pointRule.createMany({
      data: CLASSIC_RULES.map(([playerRole, gameResult, points]) => ({ format: 'CLASSIC', playerRole, gameResult, points })),
    })
    return
  }
  const pointsByKey = new Map(CLASSIC_RULES.map(([role, side, points]) => [`${role}|${side}`, points]))
  const existing = await prisma.pointRule.findMany({ where: { format: 'CLASSIC' } })
  const byKey = new Map(existing.map((rule) => [`${rule.playerRole}|${rule.gameResult}`, rule]))
  // Старые правила (Мирный|Победа …) переводим на коды ролей и сторон.
  for (const rule of existing) {
    const mapped = LEGACY_CLASSIC[`${rule.playerRole}|${rule.gameResult}`]
    if (!mapped) continue
    const key = mapped.join('|')
    const target = byKey.get(key)
    if (target && target.id !== rule.id) {
      await prisma.pointRule.delete({ where: { id: rule.id } })
      continue
    }
    if (!target) {
      const updated = await prisma.pointRule.update({
        where: { id: rule.id },
        data: { playerRole: mapped[0], gameResult: mapped[1], points: pointsByKey.get(key) },
      })
      byKey.set(key, updated)
    }
  }
}

export function findActivePointRule(format, playerRole, gameResult) {
  return prisma.pointRule.findFirst({
    where: { format, playerRole, gameResult, isActive: true },
  })
}
