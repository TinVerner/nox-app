import { randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import ExcelJS from 'exceljs'
import { prisma } from '../../shared/prisma.js'
import { CLASSIC_RULES } from '../point-rules/rules.js'

export const SNAPSHOT_SHEET = 'nox_snapshot'
const VERSION = 1
const MODELS = [
  'User', 'GameNight', 'Booking', 'Party', 'PartyPlayer', 'PointRule',
  'Rating', 'NewsPost', 'Comment', 'Reaction', 'Notification',
]
const tables = MODELS.map((name) => {
  const model = Prisma.dmmf.datamodel.models.find((item) => item.name === name)
  return {
    name,
    sheetName: name === 'Rating' ? 'rating' : model.dbName,
    delegate: name[0].toLowerCase() + name.slice(1),
    fields: model.fields.filter((field) => field.kind === 'scalar' && field.name !== 'passwordHash'),
    references: model.fields.flatMap((field) => (
      (field.relationFromFields ?? []).map((key) => ({ key, model: field.type }))
    )),
  }
})
const parentModels = new Set(tables.flatMap((table) => table.references.map((reference) => reference.model)))

export class SnapshotError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function encode(value, field) {
  if (value == null) return null
  if (field.type === 'DateTime') return value.toISOString()
  if (field.type === 'Decimal') return value.toString()
  if (typeof value === 'string' && value.length > 32767) {
    throw new SnapshotError('В базе есть текст, превышающий лимит ячейки Excel (32 767 символов).', 422)
  }
  return value
}

function decode(value, field, location) {
  if (value == null && !field.isRequired) return null
  switch (field.type) {
    case 'Int':
      if (typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) return value
      break
    case 'String':
      if (typeof value === 'string') return value
      break
    case 'Boolean':
      if (typeof value === 'boolean') return value
      break
    case 'DateTime':
      if (typeof value === 'string' || value instanceof Date) {
        const date = new Date(value)
        if (Number.isFinite(date.getTime())) return date
      }
      break
    case 'Decimal':
      if ((typeof value === 'number' || typeof value === 'string') && /^-?\d+(\.\d{1,2})?$/.test(String(value))) {
        return new Prisma.Decimal(value)
      }
      break
  }
  throw new SnapshotError(`${location}: неверное значение в столбце ${field.name}.`)
}

export async function buildClubWorkbook(db = prisma) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'NOX'
  workbook.addWorksheet(SNAPSHOT_SHEET).addRow(['version', VERSION])
  const records = await db.$transaction(tables.map((table) => db[table.delegate].findMany({
    orderBy: { id: 'asc' },
    select: Object.fromEntries(table.fields.map(({ name }) => [name, true])),
  })), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })

  for (const [index, table] of tables.entries()) {
    const sheet = workbook.addWorksheet(table.sheetName)
    sheet.columns = table.fields.map(({ name, type }) => ({
      header: name, key: name, width: type === 'DateTime' || type === 'String' ? 26 : 16,
    }))
    for (const record of records[index]) {
      sheet.addRow(table.fields.map((field) => encode(record[field.name], field)))
    }
  }
  return workbook.xlsx.writeBuffer()
}

function readSnapshot(workbook) {
  const manifest = workbook.getWorksheet(SNAPSHOT_SHEET)
  if (manifest.getCell('A1').value !== 'version' || manifest.getCell('B1').value !== VERSION) {
    throw new SnapshotError('Эта версия файла NOX не поддерживается.')
  }
  return new Map(tables.map((table) => {
    const sheet = workbook.getWorksheet(table.sheetName)
    if (!sheet) throw new SnapshotError(`В файле отсутствует лист ${table.sheetName}.`)
    const columns = new Map()
    sheet.getRow(1).eachCell((cell, index) => {
      if (columns.has(cell.value)) throw new SnapshotError(`Повторяющийся столбец на листе ${table.sheetName}.`)
      columns.set(cell.value, index)
    })
    for (const field of table.fields) {
      if (!columns.has(field.name)) throw new SnapshotError(`В листе ${table.sheetName} нет столбца ${field.name}.`)
    }
    const rows = new Map()
    sheet.eachRow((row, index) => {
      if (index === 1) return
      const location = `${table.sheetName}, строка ${index}`
      const data = Object.fromEntries(table.fields.map((field) => [
        field.name, decode(row.getCell(columns.get(field.name)).value, field, location),
      ]))
      const { id, ...values } = data
      if (id < 1 || rows.has(id)) throw new SnapshotError(`${location}: неверный или повторяющийся ID.`)
      rows.set(id, values)
    })
    return [table.name, rows]
  }))
}

async function checkDestination(tx, adminId) {
  const users = await tx.user.findMany({ select: { id: true, email: true, role: true, status: true } })
  const admin = users.find((user) => user.id === adminId && user.role === 'ADMIN' && user.status === 'ACTIVE')
  if (users.length > (admin ? 1 : 0)) {
    throw new SnapshotError('Для восстановления нужна пустая база или база только с первым администратором.', 409)
  }
  for (const table of tables) {
    if (table.name === 'User' || table.name === 'PointRule') continue
    if (await tx[table.delegate].count()) {
      throw new SnapshotError('В базе уже есть данные клуба. Для восстановления используйте новую базу.', 409)
    }
  }

  const rules = await tx.pointRule.findMany()
  const defaults = new Map(CLASSIC_RULES.map(([role, side, points]) => [`${role}:${side}`, points]))
  if (rules.some((rule) => rule.format !== 'CLASSIC' || !rule.isActive ||
    defaults.get(`${rule.playerRole}:${rule.gameResult}`) !== Number(rule.points))) {
    throw new SnapshotError('В базе уже настроены правила начисления баллов. Используйте новую базу.', 409)
  }
  return admin
}

export async function restoreSnapshot(workbook, adminId, db = prisma) {
  const data = readSnapshot(workbook)
  for (const table of tables) {
    for (const row of data.get(table.name).values()) {
      for (const { key, model } of table.references) {
        if (row[key] !== null && !data.get(model).has(row[key])) {
          throw new SnapshotError(`В листе ${table.sheetName} отсутствует связанная запись для ${key}=${row[key]}.`)
        }
      }
    }
  }

  // Avoid doing password hashing while holding the restore transaction open.
  const bootstrap = await checkDestination(db, adminId)
  const accounts = new Map()
  for (const [id, user] of data.get('User')) {
    if (user.email === bootstrap?.email) continue
    const password = randomBytes(12).toString('base64url')
    accounts.set(id, { email: user.email, password, passwordHash: await bcrypt.hash(password, 10) })
  }

  return db.$transaction(async (tx) => {
    const admin = await checkDestination(tx, adminId)
    if (admin?.email !== bootstrap?.email) throw new SnapshotError('Администратор изменился во время импорта.', 409)
    await tx.pointRule.deleteMany()

    const idMappings = new Map()
    const summary = { tables: {}, passwords: [], errors: [] }
    for (const table of tables) {
      const rows = data.get(table.name)
      const mappings = new Map()
      idMappings.set(table.name, mappings)
      const counts = { created: 0, updated: 0, skipped: 0 }
      summary.tables[table.sheetName] = counts
      const leafRows = []
      for (const [oldId, row] of rows) {
        const values = { ...row }
        for (const { key, model } of table.references) {
          if (values[key] !== null) values[key] = idMappings.get(model).get(values[key])
        }
        if (table.name === 'User') {
          if (values.email === admin?.email) {
            if (values.role !== 'ADMIN' || values.status !== 'ACTIVE') {
              throw new SnapshotError('Email первого администратора занят в файле другим аккаунтом.', 409)
            }
            await tx.user.update({ where: { id: admin.id }, data: values })
            mappings.set(oldId, admin.id)
            counts.updated += 1
            continue
          }
          const { email, password, passwordHash } = accounts.get(oldId)
          values.passwordHash = passwordHash
          summary.passwords.push({ email, password })
        }
        if (parentModels.has(table.name)) {
          const record = await tx[table.delegate].create({ data: values, select: { id: true } })
          mappings.set(oldId, record.id)
          counts.created += 1
        } else {
          leafRows.push(values)
        }
      }
      if (leafRows.length) counts.created = (await tx[table.delegate].createMany({ data: leafRows })).count
    }
    return summary
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 120000 })
}
