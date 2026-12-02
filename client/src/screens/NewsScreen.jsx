import { useEffect, useState } from 'react'
import { apiFetch } from '../api'
import Modal from '../components/Modal'
import { minskDateTime } from '../time'

function PublishedTime({ createdAt }) {
  const label = createdAt && minskDateTime(createdAt)
  return label ? <time className="news-time" dateTime={createdAt}>{label}</time> : null
}

function HeartIcon({ active }) {
  return (
    <svg className="news-heart__icon" viewBox="0 0 24 24" aria-hidden="true">
      {active ? (
        <path
          fill="currentColor"
          d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
        />
      ) : (
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          d="M12.1 20.55l-.1.1-.11-.1C6.14 15.24 2.5 12.02 2.5 8.5 2.5 5.7 4.7 3.5 7.5 3.5c1.74 0 3.41.88 4.5 2.25C13.09 4.38 14.76 3.5 16.5 3.5c2.8 0 5 2.2 5 5 0 3.52-3.64 6.74-9.4 12.05z"
        />
      )}
    </svg>
  )
}

function AuthLikeModal({ onClose, onLogin }) {
  return (
    <Modal title="Требуется авторизация" eyebrow="Лайк" onClose={onClose}>
      <p>Чтобы поставить лайк, войдите в аккаунт.</p>
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={onClose}>Отмена</button>
        <button type="button" className="btn-primary" onClick={() => { onClose(); onLogin() }}>Войти</button>
      </div>
    </Modal>
  )
}

function CommentsModal({ item, me, onClose, onLogin }) {
  const [rows, setRows] = useState(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const isAdmin = me?.role === 'ADMIN'

  useEffect(() => {
    let cancelled = false
    apiFetch('/api/news/' + item.id + '/comments')
      .then((response) => (response.ok ? response.json() : []))
      .then((list) => {
        if (!cancelled) setRows(list)
      })
      .catch(() => {
        if (!cancelled) setRows([])
      })
    return () => {
      cancelled = true
    }
  }, [item.id])

  async function submit(event) {
    event.preventDefault()
    const body = text.trim()
    if (!body) {
      setError('Напишите комментарий')
      return
    }
    setError('')
    const response = await apiFetch('/api/news/' + item.id + '/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(data.error || 'не вышло')
      return
    }
    setRows((prev) => [...(prev || []), data])
    setText('')
  }

  async function remove(commentId) {
    setError('')
    const response = await apiFetch('/api/news/' + item.id + '/comments/' + commentId, { method: 'DELETE' })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      setError(data.error || 'не вышло')
      return
    }
    setRows((prev) => (prev || []).filter((row) => row.id !== commentId))
  }

  return (
    <Modal title={item.title} eyebrow="Комментарии" onClose={onClose} showClose>
      {rows === null ? null : rows.length === 0 ? (
        <p className="muted">пока нет комментариев</p>
      ) : (
        <div className="comment-list">
          {rows.map((row) => (
            <div className="comment" key={row.id}>
              <div className="comment__content">
                <div className="news-meta">
                  <strong>{row.nick}</strong>
                  <PublishedTime createdAt={row.createdAt} />
                </div>
                <p>{row.body}</p>
              </div>
              {me && (isAdmin || row.userId === me.id) ? (
                <button type="button" className="btn-ghost btn-s" onClick={() => remove(row.id)}>Удалить</button>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {me ? (
        <form className="stack" onSubmit={submit}>
          <textarea value={text} onChange={(event) => setText(event.target.value)} placeholder="комментарий" />
          {error ? <p className="error">{error}</p> : null}
          <div className="modal-actions">
            <button type="submit" className="btn-primary">Отправить</button>
          </div>
        </form>
      ) : (
        <p className="muted">
          Чтобы написать, <a className="comment-login" href="/login" onClick={(event) => { event.preventDefault(); onLogin() }}>войдите</a>
        </p>
      )}
    </Modal>
  )
}

function CreateNewsModal({ onClose, onCreated, loading }) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (busy || loading || !title.trim() || !body.trim()) return
    setBusy(true)
    setError('')
    try {
      const response = await apiFetch('/api/news', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.id) {
        setError(data?.error || 'Не удалось опубликовать новость')
        return
      }
      onCreated(data)
    } catch {
      setError('Не удалось опубликовать новость')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Создать новость" onClose={() => { if (!busy) onClose() }}>
      <form className="stack" onSubmit={submit}>
        <label>
          Заголовок
          <input required maxLength={250} value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          Текст новости
          <textarea required rows={5} value={body} onChange={(event) => setBody(event.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Отмена</button>
          <button type="submit" className="btn-primary" disabled={busy || loading || !title.trim() || !body.trim()}>
            {busy ? 'Публикуем…' : 'Опубликовать'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function NewsScreen({ me, onLogin }) {
  const [news, setNews] = useState(null)
  const [likes, setLikes] = useState({})
  const [openId, setOpenId] = useState(null)
  const [authLike, setAuthLike] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [error, setError] = useState('')
  const open = news?.find((item) => item.id === openId)
  const isAdmin = me?.role === 'ADMIN'
  const isHost = me?.role === 'HOST'

  useEffect(() => {
    const controller = new AbortController()
    apiFetch('/api/news', { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Не удалось загрузить новости')
        return response.json()
      })
      .then((items) => {
        if (!controller.signal.aborted) setNews(items)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setNews([])
        setError('Не удалось загрузить новости')
      })
    return () => controller.abort()
  }, [])

  async function react(item) {
    if (!me) {
      setAuthLike(true)
      return
    }
    const response = await apiFetch('/api/news/' + item.id + '/reactions', { method: 'POST' })
    if (!response.ok) return
    const data = await response.json()
    setLikes((prev) => ({ ...prev, [item.id]: data }))
  }

  async function removePost() {
    if (!deleteTarget || deleting) return
    const item = deleteTarget
    setDeleting(true)
    setDeleteError('')
    try {
      const response = await apiFetch('/api/news/' + item.id, { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        setDeleteError(data.error || 'Не удалось удалить новость')
        return
      }
      if (openId === item.id) setOpenId(null)
      setNews((items) => items.filter((post) => post.id !== item.id))
      setDeleteTarget(null)
    } catch {
      setDeleteError('Не удалось удалить новость')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <section className="screen">
      <div className="page-head">
        <div>
          <p className="eyebrow">Новости</p>
          <h1>Лента клуба</h1>
        </div>
        {isHost && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>Создать новость</button>
        )}
      </div>
      {error ? <p className="error">{error}</p> : null}
      {news?.length === 0 && !error && <p className="muted">Пока нет новостей</p>}
      {news?.map((item) => {
        const liked = likes[item.id]?.liked ?? item.liked
        const count = likes[item.id]?.likes ?? item.likes ?? 0
        return (
          <article key={item.id} className="panel news-card">
            <header className="news-meta">
              <h2>{item.title}</h2>
              <PublishedTime createdAt={item.createdAt} />
            </header>
            <p className="news-card__body">{item.body}</p>
            <div className="news-actions">
              <button
                type="button"
                className="news-heart"
                aria-pressed={liked ? 'true' : 'false'}
                aria-label={liked ? 'Убрать лайк' : 'Нравится'}
                onClick={() => react(item)}
              >
                <HeartIcon active={Boolean(liked)} />
                <span className="news-heart__count">{count}</span>
              </button>
              <button type="button" className="btn-ghost btn-s" onClick={() => setOpenId(item.id)}>
                Комментарии
              </button>
              {isAdmin || (isHost && item.authorId === me.id) ? (
                <button type="button" className="btn-ghost btn-s" onClick={() => {
                  setDeleteError('')
                  setDeleteTarget(item)
                }}>
                  Удалить
                </button>
              ) : null}
            </div>
          </article>
        )
      })}
      {deleteTarget && (
        <Modal title="Удалить новость?" onClose={() => { if (!deleting) setDeleteTarget(null) }}>
          <p>Вы точно хотите удалить новость «{deleteTarget.title}»?</p>
          {deleteError && <p className="error" role="alert">{deleteError}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-ghost" disabled={deleting} onClick={() => setDeleteTarget(null)}>Отмена</button>
            <button type="button" className="btn-danger" disabled={deleting} onClick={removePost}>Удалить</button>
          </div>
        </Modal>
      )}
      {creating && isHost && (
        <CreateNewsModal
          loading={news === null}
          onClose={() => setCreating(false)}
          onCreated={(item) => {
            setNews((items) => [item, ...items])
            setError('')
            setCreating(false)
          }}
        />
      )}
      {open && <CommentsModal item={open} me={me} onClose={() => setOpenId(null)} onLogin={onLogin} />}
      {authLike && <AuthLikeModal onClose={() => setAuthLike(false)} onLogin={onLogin} />}
    </section>
  )
}
