import { useEffect, useState } from 'react'
import { apiFetch } from '../api'
import Modal from '../components/Modal'

const ROLE = {
  PLAYER: 'игрок',
  HOST: 'ведущий',
  ADMIN: 'администратор',
}

export default function PlayersScreen({ onOpen }) {
  const [rows, setRows] = useState(null)
  const [selected, setSelected] = useState(null)
  const [bonus, setBonus] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  function load() {
    Promise.all([
      apiFetch('/api/members').then((r) => (r.ok ? r.json() : [])),
      apiFetch('/api/rating').then((r) => (r.ok ? r.json() : [])),
    ])
      .then(([members, rating]) => {
        const byId = new Map((rating || []).map((row) => [row.id, row]))
        setRows((members || []).map((member) => ({
          id: member.id,
          nick: member.nick,
          role: member.role,
          rating: byId.get(member.id) || null,
          bonus: member.bonus,
        })))
      })
      .catch(() => setRows([]))
  }

  useEffect(() => {
    load()
  }, [])

  function openBonus(row) {
    setError('')
    setSaved(false)
    setBonus(String(row.bonus ?? 0))
    setSelected(row)
  }

  async function saveBonus() {
    if (!selected || saving) return
    setSaved(false)
    setError('')
    setSaving(true)
    try {
      const res = await apiFetch('/api/users/' + selected.id + '/bonus', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bonus: Number(bonus) }),
      })
      const updated = await res.json().catch(() => ({}))
      if (!res.ok || updated.bonus == null) {
        setError(updated.error || 'Не удалось сохранить баланс')
        return
      }
      setRows((list) => (list || []).map((row) => (
        row.id === selected.id ? { ...row, bonus: updated.bonus } : row
      )))
      setBonus(String(updated.bonus))
      setSaved(true)
    } catch {
      setError('Не удалось сохранить баланс')
    } finally {
      setSaving(false)
    }
  }

  function closeBonus() {
    if (!saving) setSelected(null)
  }

  return (
    <section className="screen">
      <p className="eyebrow">Ведущий</p>
      <h1>Игроки</h1>
      <p className="lede">Список участников и корректировка бонусов.</p>
      {rows === null ? null : rows.length === 0 ? (
        <p className="muted">пусто</p>
      ) : (
        <div className="member-grid">
          {rows.map((row) => (
            <article key={row.id} className="member-card">
              <button type="button" className="btn-ghost btn-s" onClick={() => onOpen(row.id)}>{row.nick}</button>
              <p>{ROLE[row.role] || row.role}</p>
              <p>бонусы: {row.bonus == null ? '—' : row.bonus}</p>
              {row.rating ? (
                <p>{row.rating.points} очков, игр {row.rating.games}</p>
              ) : (
                <p>в рейтинге нет</p>
              )}
              <button type="button" className="btn-secondary btn-s" onClick={() => openBonus(row)}>Баланс</button>
            </article>
          ))}
        </div>
      )}
      {selected && (
        <Modal title={selected.nick} eyebrow="Бонусы" onClose={closeBonus}>
          <div className="user-card">
            <div className="user-rank">
              <label htmlFor="player-bonus">Баланс бонусов</label>
              <input id="player-bonus" type="number" step="0.01" value={bonus} disabled={saving} onChange={(event) => {
                setBonus(event.target.value)
                setSaved(false)
                setError('')
              }} />
              <button type="button" className="btn-secondary btn-s" disabled={saving || !bonus.trim()} onClick={saveBonus}>Сохранить баланс</button>
            </div>
            {error ? <p className="error">{error}</p> : null}
            {saved && <p className="bonus-saved" role="status">Бонусный баланс сохранён</p>}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={closeBonus} disabled={saving}>Закрыть</button>
          </div>
        </Modal>
      )}
    </section>
  )
}
