// Время вечеров всегда минское: сервер читает ввод ведущего как +03:00,
// и у игрока с другим поясом в браузере время не должно сдвигаться.
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const DAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export function minskFields(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Minsk',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return (type) => parts.find((part) => part.type === type).value
}

/** «пт 5 дек» и «19:00» или «19:00–23:00», если передан конец. */
export function nightParts(iso, endsAt) {
  const value = minskFields(iso)
  if (!value) return { label: '', time: '' }
  const end = endsAt ? minskFields(endsAt) : null
  const startClock = `${value('hour')}:${value('minute')}`
  return {
    label: `${DAYS[WEEKDAY[value('weekday')]]} ${Number(value('day'))} ${MONTHS[Number(value('month')) - 1]}`,
    time: end ? `${startClock}–${end('hour')}:${end('minute')}` : startClock,
  }
}

/** Значение для <input type="datetime-local"> в минском времени. */
export function toMinskInput(iso) {
  const value = minskFields(iso)
  if (!value) return ''
  return `${value('year')}-${value('month')}-${value('day')}T${value('hour')}:${value('minute')}`
}

/** «5 дек., 19:00» в минском времени. */
export function minskDateTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('ru-RU', {
    timeZone: 'Europe/Minsk',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** «15 BYN», «15.5 BYN» или «Бесплатно». */
export function priceText(value) {
  const price = Number(value)
  return Number.isFinite(price) && price > 0 ? `${price} BYN` : 'Бесплатно'
}
