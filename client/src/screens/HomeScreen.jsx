import { useEffect, useState } from 'react'
import { apiFetch } from '../api'
import { nightParts, priceText } from '../time'

const KIND_LABEL = {
  CLASSIC: 'Классика',
  NOVICE: 'Новички',
}

export default function HomeScreen({ onOpenSchedule, reloadKey = 0 }) {
  const [games, setGames] = useState(null)

  useEffect(() => {
    apiFetch('/api/games')
      .then((r) => (r.ok ? r.json() : []))
      .then(setGames)
      .catch(() => setGames([]))
  }, [reloadKey])

  const next = (games || [])
    .filter((game) => new Date(game.startsAt).getTime() >= Date.now())
    .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt))
    .slice(0, 5)

  return (
    <section className="screen screen--home">
      <div className="hero">
        <h1 className="hero-title">NOX</h1>
        <p className="hero-lead">Клуб спортивной мафии. Вечера за одним столом.</p>
        <div className="hero-actions">
          <button type="button" className="btn-primary" onClick={onOpenSchedule}>Записаться</button>
          <button type="button" className="btn-secondary" onClick={onOpenSchedule}>Подробнее</button>
        </div>
      </div>
      <div className="screen-block" id="upcoming">
        <p className="eyebrow">Ближайшие вечера</p>
        <h2 className="page-title">Расписание</h2>
        {games === null ? null : next.length === 0 ? (
          <p className="muted">пусто</p>
        ) : (
          <div className="night-list">
            {next.map((game) => {
              const when = nightParts(game.startsAt)
              return (
                <article key={game.id} className="night-card">
                  <div className="night-card__when">
                    <span>{when.label}</span>
                    <span className="night-card__time">{when.time}</span>
                  </div>
                  <div>
                    <h3 className="night-card__title">{game.title}</h3>
                    <p className="muted">{KIND_LABEL[game.kind] || game.kind} · {game.taken ?? 0} из {game.seats}</p>
                    {game.description ? <p>{game.description}</p> : null}
                  </div>
                  <div className="night-card__side">
                    <span className="price">{priceText(game.price)}</span>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
