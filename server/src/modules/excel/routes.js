import { Router } from 'express'
import multer from 'multer'
import { meOrNull } from '../auth/session.js'
import { buildClubWorkbook, importClubWorkbook } from './workbook.js'
import { SnapshotError } from './snapshot.js'

const router = Router()
const MAX_FILE_SIZE = 5 * 1024 * 1024
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE + 1 },
})
const readUpload = upload.single('file')

function readWorkbookUpload(req, res, next) {
  readUpload(req, res, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Размер файла не должен превышать 5 МБ.' })
    }
    next(error)
  })
}

async function requireAdmin(req, res) {
  const me = await meOrNull(req)
  if (!me || me.role !== 'ADMIN') {
    res.status(403).json({ error: 'только админ' })
    return null
  }
  return me
}

router.get('/excel/export', async (req, res) => {
  try {
    if (!(await requireAdmin(req, res))) return
    const buffer = await buildClubWorkbook()
    if (buffer.byteLength > MAX_FILE_SIZE) throw new SnapshotError('Снимок превышает лимит Excel-импорта в 5 МБ.', 422)
    const stamp = new Date().toISOString().slice(0, 10)
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    res.setHeader('Content-Disposition', `attachment; filename="nox-club-${stamp}.xlsx"`)
    res.send(Buffer.from(buffer))
  } catch (error) {
    if (error instanceof SnapshotError) return res.status(error.status).json({ error: error.message })
    console.error(error)
    res.status(500).json({ error: 'не вышло выгрузить' })
  }
})

async function adminOnly(req, res, next) {
  try {
    req.admin = await requireAdmin(req, res)
    if (req.admin) next()
  } catch (error) {
    next(error)
  }
}

router.post('/excel/import', adminOnly, readWorkbookUpload, async (req, res) => {
  try {
    const me = req.admin
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ error: 'нужен файл .xlsx' })
    }
    if (req.file.size > MAX_FILE_SIZE) return res.status(413).json({ error: 'Размер файла не должен превышать 5 МБ.' })
    const name = String(req.file.originalname || '').toLowerCase()
    if (!name.endsWith('.xlsx')) {
      return res.status(400).json({ error: 'только .xlsx' })
    }
    const summary = await importClubWorkbook(req.file.buffer, me.id)
    res.json(summary)
  } catch (error) {
    if (error instanceof SnapshotError) return res.status(error.status).json({ error: error.message })
    if (error.code === 'P2034') return res.status(409).json({ error: 'Данные изменились во время импорта. Повторите попытку.' })
    if (error.code === 'P2002' || error.code === 'P2000' || error.code === 'P2020' || error.code === 'P2003') {
      return res.status(400).json({ error: 'В файле есть дубликаты или значения, несовместимые с базой. Импорт отменён.' })
    }
    console.error(error)
    res.status(500).json({ error: 'не вышло загрузить' })
  }
})

export default router
