import { useEffect, useState } from 'react'
import { apiFetch } from '../api'

const PHONE_ERROR = 'Некорректный телефон: укажи номер в формате +375 XX XXX XX XX'

/** Optional phone: empty OK; otherwise exact BY mobile +375 + 9 digits. */
function normalizePhone(value) {
  return String(value ?? '').trim().replace(/[\s()-]/g, '')
}

function phoneIsValid(value) {
  const compact = normalizePhone(value)
  if (!compact) return true
  return /^\+375\d{9}$/.test(compact)
}

const ROLE_ORDER = [
  { role: 'CIVILIAN', label: 'мирный житель' },
  { role: 'SHERIFF', label: 'шериф' },
  { role: 'MAFIA', label: 'мафия' },
  { role: 'DON', label: 'дон' },
]

function formatWinRate(value) {
  if (value == null || Number.isNaN(Number(value))) return '—'
  const n = Number(value)
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`
}

function roleRows(byRole) {
  const map = new Map((byRole || []).map((row) => [row.role, row]))
  return ROLE_ORDER.map((base) => {
    const row = map.get(base.role)
    return {
      role: base.role,
      label: row?.label || base.label,
      games: row?.games ?? 0,
      wins: row?.wins ?? 0,
      winRate: row?.winRate ?? null,
    }
  })
}

function formatBonus(value) {
  if (value == null || value === '' || Number.isNaN(Number(value))) return '0'
  const n = Number(value)
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

export default function ProfileScreen({ me, onAccount }) {
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState(me?.email || '')
  const [nick, setNick] = useState(me?.nick || '')
  const [login, setLogin] = useState(me?.login || me?.email || '')
  const [bonus, setBonus] = useState(me?.bonus ?? 0)
  const [accountError, setAccountError] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const [accountNote, setAccountNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [passwordNote, setPasswordNote] = useState('')
  const [changing, setChanging] = useState(false)
  const [stats, setStats] = useState(null)
  const showGameStats = me?.role === 'PLAYER'
  const showBonus = me?.role === 'PLAYER'

  useEffect(() => {
    let cancelled = false
    apiFetch('/api/me')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        setPhone(data.phone || '')
        setEmail(data.email || '')
        setNick(data.nick || '')
        setLogin(data.login || data.email || '')
        if (data.bonus != null) setBonus(data.bonus)
      })
      .catch(() => {})
    if (showGameStats) {
      apiFetch('/api/me/stats')
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (!cancelled) setStats(data)
        })
        .catch(() => {
          if (!cancelled) setStats(null)
        })
    }
    return () => {
      cancelled = true
    }
  }, [showGameStats])

  if (!me) return null

  function changeEmail(value) {
    setAccountError('')
    setPhoneError('')
    setAccountNote('')
    setEmail(value)
    setLogin(value)
  }

  async function saveAccount(event) {
    event.preventDefault()
    if (saving) return
    setAccountError('')
    setPhoneError('')
    setAccountNote('')
    if (!nick.trim() || !email.trim() || !login.trim()) {
      setAccountError('Заполните все поля.')
      return
    }
    if (login.trim() !== email.trim()) {
      setAccountError('Логин должен совпадать с email')
      return
    }
    if (!phoneIsValid(phone)) {
      setPhoneError(PHONE_ERROR)
      return
    }
    setSaving(true)
    try {
      const response = await apiFetch('/api/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nick, email, phone: normalizePhone(phone), login }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const msg = data.error || 'не вышло'
        if (typeof msg === 'string' && msg.includes('телефон')) setPhoneError(msg)
        else setAccountError(msg)
        return
      }
      setPhone(data.phone || '')
      setEmail(data.email || '')
      setNick(data.nick || '')
      setLogin(data.login || data.email || '')
      if (data.bonus != null) setBonus(data.bonus)
      onAccount?.(data)
      setPasswordNote('')
      setAccountNote('Изменения сохранены')
    } catch {
      setAccountError('не вышло')
    } finally {
      setSaving(false)
    }
  }

  async function savePassword(event) {
    event.preventDefault()
    if (changing) return
    setPasswordError('')
    setPasswordNote('')
    if (!currentPassword || !newPassword || !confirmPassword) {
      setPasswordError('Заполните все поля.')
      return
    }
    setChanging(true)
    try {
      const response = await apiFetch('/api/me/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirm: confirmPassword,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setPasswordError(data.error || 'не вышло')
        return
      }
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setAccountNote('')
      setPasswordNote('Пароль обновлён')
    } catch {
      setPasswordError('не вышло')
    } finally {
      setChanging(false)
    }
  }

  return (
    <section className="screen profile-screen">
      <header className="profile-head">
        <div className="profile-head__titles">
          <p className="eyebrow">Личный кабинет</p>
          <h1>Профиль</h1>
          {accountNote || passwordNote ? (
            <p className="profile-head__note status-ok">{accountNote || passwordNote}</p>
          ) : null}
        </div>
      </header>

      {showBonus ? (
        <div className="profile-stats panel stack">
          <div className="profile-card__header">
            <h2 className="profile-card__title">Бонусный баланс</h2>
            <p className="profile-card__subtitle">Начисляет ведущий</p>
          </div>
          <div className="profile-stats__row">
            <span>Доступно</span>
            <strong className="profile-stats__accent">{formatBonus(bonus)}</strong>
          </div>
        </div>
      ) : null}

      {showGameStats ? (
        <div className="profile-stats panel stack">
          <div className="profile-card__header">
            <h2 className="profile-card__title">Игровая статистика</h2>
          </div>
          {!stats ? (
            <p className="muted">загрузка…</p>
          ) : (
            <>
              <div className="profile-stats__row">
                <span>Игр</span>
                <strong>{stats.games}</strong>
              </div>
              <div className="profile-stats__row">
                <span>Очки</span>
                <strong>{stats.points}</strong>
              </div>
              <div className="profile-stats__row">
                <span>Win%</span>
                <strong className="profile-stats__accent">
                  {stats.games === 0 ? 'нет сыгранных партий' : formatWinRate(stats.winRate)}
                </strong>
              </div>
              <div className="profile-stats__roles">
                <p className="muted">По ролям</p>
                {roleRows(stats.byRole).map((row) => (
                  <div key={row.role} className="profile-stats__row">
                    <span>{row.label}</span>
                    <strong>
                      {row.games === 0 ? (
                        <>
                          нет сыгранных партий
                          <span className="muted"> · 0/0</span>
                        </>
                      ) : (
                        <>
                          {formatWinRate(row.winRate)}
                          <span className="muted"> · {row.wins}/{row.games}</span>
                        </>
                      )}
                    </strong>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="profile-grid">
        <form className="profile-card" onSubmit={saveAccount}>
          <div className="profile-card__header">
            <h2 className="profile-card__title">Аккаунт</h2>
            <p className="profile-card__subtitle">Контактные данные и имя в клубе</p>
          </div>
          <div className="profile-card__fields">
            <label>
              Телефон
              <input
                value={phone}
                placeholder="+375 ___ __ __"
                onChange={(event) => {
                  setAccountError('')
                  setPhoneError('')
                  setAccountNote('')
                  setPhone(event.target.value)
                }}
              />
              {phoneError ? <span className="error profile-card__msg">{phoneError}</span> : null}
            </label>
            <label>
              Email
              <input type="email" value={email} onChange={(event) => changeEmail(event.target.value)} required />
            </label>
            <label>
              Ник
              <input value={nick} onChange={(event) => { setAccountError(''); setAccountNote(''); setNick(event.target.value) }} required />
            </label>
            <label>
              Логин
              <input type="email" value={login} onChange={(event) => changeEmail(event.target.value)} required />
            </label>
          </div>
          {accountError ? <p className="error profile-card__msg">{accountError}</p> : null}
          <div className="profile-card__footer">
            <button type="submit" className="btn-primary" disabled={saving}>Сохранить изменения</button>
          </div>
        </form>

        <form className="profile-card" onSubmit={savePassword}>
          <div className="profile-card__header">
            <h2 className="profile-card__title">Смена пароля</h2>
            <p className="profile-card__subtitle">Подтвердите изменение текущим паролем</p>
          </div>
          <div className="profile-card__fields">
            <label>
              Текущий пароль
              <input
                type="password"
                value={currentPassword}
                placeholder="Введите текущий пароль"
                onChange={(event) => { setPasswordError(''); setPasswordNote(''); setCurrentPassword(event.target.value) }}
              />
            </label>
            <label>
              Новый пароль
              <input
                type="password"
                value={newPassword}
                placeholder="Введите новый пароль"
                onChange={(event) => { setPasswordError(''); setPasswordNote(''); setNewPassword(event.target.value) }}
              />
            </label>
            <label>
              Повторите пароль
              <input
                type="password"
                value={confirmPassword}
                placeholder="Повторите новый пароль"
                onChange={(event) => { setPasswordError(''); setPasswordNote(''); setConfirmPassword(event.target.value) }}
              />
            </label>
          </div>
          {passwordError ? <p className="error profile-card__msg">{passwordError}</p> : null}
          <div className="profile-card__footer">
            <button type="submit" className="btn-ghost" disabled={changing}>Сменить пароль</button>
          </div>
        </form>
      </div>
    </section>
  )
}
