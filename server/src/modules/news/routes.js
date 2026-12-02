import { Router } from 'express'
import { prisma } from '../../shared/prisma.js'
import { idParam } from '../../shared/input.js'
import { meOrNull } from '../auth/session.js'

const router = Router()

function newsJson(post, liked = false) {
  return {
    id: post.id,
    authorId: post.authorId,
    title: post.title,
    body: post.content,
    createdAt: post.createdAt,
    likes: post._count?.reactions ?? 0,
    liked,
  }
}

router.get('/news', async (req, res) => {
  const items = await prisma.newsPost.findMany({
    where: { status: 'PUBLISHED' },
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { reactions: true } } },
  })
  const mine = req.userId
    ? new Set((await prisma.reaction.findMany({
      where: { userId: req.userId },
      select: { postId: true },
    })).map((row) => row.postId))
    : new Set()
  res.json(items.map((item) => newsJson(item, mine.has(item.id))))
})

router.post('/news', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  if (me.role !== 'HOST') return res.status(403).json({ error: 'публиковать новости может ведущий' })

  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : ''
  const content = typeof req.body?.body === 'string' ? req.body.body.trim() : ''
  if (!title || !content) return res.status(400).json({ error: 'Укажите заголовок и текст новости' })
  if (title.length > 250) return res.status(400).json({ error: 'Заголовок должен быть не длиннее 250 символов' })

  const post = await prisma.newsPost.create({
    data: { authorId: me.id, title, content },
  })
  res.status(201).json(newsJson(post))
})

router.delete('/news/:id', async (req, res) => {
  const me = await meOrNull(req)
  if (me?.role !== 'HOST' && me?.role !== 'ADMIN') return res.status(403).json({ error: 'нет прав на удаление новостей' })
  const postId = idParam(req.params.id)
  if (!postId) return res.status(404).json({ error: 'новость не найдена' })
  const removed = await prisma.newsPost.deleteMany({
    where: me.role === 'HOST' ? { id: postId, authorId: me.id } : { id: postId },
  })
  if (removed.count) return res.json({ ok: true })

  if (me.role === 'HOST' && await prisma.newsPost.findUnique({ where: { id: postId }, select: { id: true } })) {
    return res.status(403).json({ error: 'Ведущий может удалять только свои новости' })
  }
  res.status(404).json({ error: 'новость не найдена' })
})

router.get('/news/:id/comments', async (req, res) => {
  const postId = idParam(req.params.id)
  if (!postId) return res.status(404).json({ error: 'новость не найдена' })
  const comments = await prisma.comment.findMany({
    where: { postId },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { displayName: true } } },
  })
  res.json(comments.map((comment) => ({
    id: comment.id,
    userId: comment.userId,
    body: comment.content,
    createdAt: comment.createdAt,
    nick: comment.user.displayName,
  })))
})

router.post('/news/:id/comments', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  const postId = idParam(req.params.id)
  const content = String(req.body.body || '').trim()
  if (!postId || !content) return res.status(400).json({ error: 'нужен текст' })
  const post = await prisma.newsPost.findUnique({ where: { id: postId } })
  if (!post) return res.status(404).json({ error: 'новость не найдена' })
  const comment = await prisma.comment.create({
    data: { postId, userId: me.id, content },
  })
  res.status(201).json({ id: comment.id, userId: me.id, body: comment.content, createdAt: comment.createdAt, nick: me.displayName })
})

router.delete('/news/:id/comments/:commentId', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  const postId = idParam(req.params.id)
  const commentId = idParam(req.params.commentId)
  const comment = postId && commentId
    ? await prisma.comment.findFirst({ where: { id: commentId, postId } })
    : null
  if (!comment) return res.status(404).json({ error: 'не найдено' })
  const canModerate = me.role === 'ADMIN' || comment.userId === me.id
  if (!canModerate) return res.status(403).json({ error: 'нельзя' })
  await prisma.comment.delete({ where: { id: comment.id } })
  res.json({ ok: true })
})

router.post('/news/:id/reactions', async (req, res) => {
  const me = await meOrNull(req)
  if (!me) return res.status(401).json({ error: 'сначала войди' })
  const postId = idParam(req.params.id)
  const post = postId ? await prisma.newsPost.findUnique({ where: { id: postId } }) : null
  if (!post) return res.status(404).json({ error: 'новость не найдена' })
  const where = { postId_userId: { postId, userId: me.id } }
  const existing = await prisma.reaction.findUnique({ where })
  if (existing) await prisma.reaction.deleteMany({ where: { id: existing.id } })
  else {
    await prisma.reaction.create({ data: { postId, userId: me.id, reactionType: 'LIKE' } }).catch((error) => {
      if (error.code !== 'P2002') throw error
    })
  }
  const likes = await prisma.reaction.count({ where: { postId } })
  res.json({ likes, liked: !existing })
})

export default router
