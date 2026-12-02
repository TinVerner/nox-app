import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { importClubWorkbook } from '../src/modules/excel/workbook.js'
import { SnapshotError } from '../src/modules/excel/snapshot.js'
import { prisma } from '../src/shared/prisma.js'

try {
  const file = process.argv[2]
  if (!file || process.argv.length !== 3) {
    throw new SnapshotError('Использование: node scripts/restore-excel.js путь-к-файлу.xlsx')
  }
  const result = await importClubWorkbook(await readFile(file), null)
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.status ? error.message : 'Не удалось восстановить данные из файла Excel.')
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
