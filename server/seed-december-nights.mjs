/**
 * One-off: seed Dec 2026 Fri/Sat/Sun game nights into live `nox` (Europe/Minsk).
 * Idempotent by title. Does not truncate or touch nox_test.
 */
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

/** Minsk wall-clock → Date (UTC instant) */
function minsk(isoLocal) {
  return new Date(`${isoLocal}+03:00`)
}

const NIGHTS = [
  {
    title: 'Пятничный разгон',
    description: 'Первый стол декабря в NOX: разогрев перед выходными.',
    starts: '2026-12-04T19:00:00',
    price: 40,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Северный свет',
    description: 'Суббота в клубе: холод снаружи, жар за столом.',
    starts: '2026-12-05T18:00:00',
    price: 50,
    capacity: 10,
    format: 'CLASSIC',
  },
  {
    title: 'Воскресный пульс',
    description: 'Тихий Минск, громкая классика. Места ограничены.',
    starts: '2026-12-06T20:00:00',
    price: 50,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Чёрный лёд',
    description: 'Пятница для тех, кто не боится блефа.',
    starts: '2026-12-11T18:00:00',
    price: 40,
    capacity: 10,
    format: 'CLASSIC',
  },
  {
    title: 'Городской фол',
    description: 'Субботняя классика клуба NOX на весь состав.',
    starts: '2026-12-12T19:00:00',
    price: 50,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Тихий дон',
    description: 'Воскресенье: шерифы, доны и чистая игра.',
    starts: '2026-12-13T18:00:00',
    price: 50,
    capacity: 10,
    format: 'CLASSIC',
  },
  {
    title: 'Декабрьский азарт',
    description: 'Предновогодний пятничный стол — бери друга.',
    starts: '2026-12-18T20:00:00',
    price: 40,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Мафия на Немиге',
    description: 'Суббота в центре: места заканчиваются быстро.',
    starts: '2026-12-19T19:00:00',
    price: 50,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Красная площадь',
    description: 'Воскресный вечер для сильных составов.',
    starts: '2026-12-20T18:00:00',
    price: 50,
    capacity: 10,
    format: 'CLASSIC',
  },
  // 25 Dec excluded (holiday)
  {
    title: 'Ёлка и алиби',
    description: 'Постпраздничный стол 26 декабря — продолжаем сезон.',
    starts: '2026-12-26T20:00:00',
    price: 50,
    capacity: 12,
    format: 'CLASSIC',
  },
  {
    title: 'Финиш года',
    description: 'Последнее воскресенье декабря: закрываем красиво.',
    starts: '2026-12-27T19:00:00',
    price: 50,
    capacity: 10,
    format: 'CLASSIC',
  },
]

// Book a few PLAYER users onto only some nights (by title)
const BOOKINGS = [
  { email: 'tin@nox.app', nightTitle: 'Северный свет' },
  { email: 'dentessa@nox.club', nightTitle: 'Северный свет' },
  { email: 'brotuzik@nox.club', nightTitle: 'Северный свет' },
  { email: 'maxx@gmail.com', nightTitle: 'Мафия на Немиге' },
  { email: 'archie@nox.club', nightTitle: 'Мафия на Немиге' },
  { email: 'serafima@nox.club', nightTitle: 'Финиш года' },
  { email: 'markiza@nox.club', nightTitle: 'Финиш года' },
  { email: 'volk@nox.club', nightTitle: 'Чёрный лёд' },
]

async function main() {
  const db = await prisma.$queryRaw`SELECT current_database() AS name`
  const dbName = db[0]?.name
  if (dbName !== 'nox') {
    throw new Error(`Refuse: connected to "${dbName}", expected "nox"`)
  }

  let host = await prisma.user.findFirst({
    where: { email: 'tin2@nox.club', role: 'HOST', status: 'ACTIVE' },
  })
  if (!host) {
    host = await prisma.user.findFirst({ where: { role: 'HOST', status: 'ACTIVE' }, orderBy: { id: 'asc' } })
  }
  if (!host) throw new Error('No ACTIVE HOST found')

  const created = []
  const skipped = []

  for (const n of NIGHTS) {
    const existing = await prisma.gameNight.findFirst({ where: { title: n.title } })
    if (existing) {
      skipped.push(n.title)
      continue
    }
    const startsAt = minsk(n.starts)
    const endsAt = new Date(startsAt.getTime() + 5 * 60 * 60 * 1000)
    const registrationDeadlineAt = new Date(startsAt.getTime() - 2 * 60 * 60 * 1000)
    const night = await prisma.gameNight.create({
      data: {
        hostId: host.id,
        format: n.format,
        title: n.title,
        description: n.description,
        startsAt,
        endsAt,
        registrationDeadlineAt,
        capacity: n.capacity,
        price: n.price,
        status: 'PUBLISHED',
      },
    })
    created.push(night)
  }

  const booked = []
  const bookSkipped = []
  for (const b of BOOKINGS) {
    const user = await prisma.user.findUnique({ where: { email: b.email } })
    const night = await prisma.gameNight.findFirst({ where: { title: b.nightTitle } })
    if (!user || user.role !== 'PLAYER' || user.status !== 'ACTIVE') {
      bookSkipped.push(`${b.email} (bad user)`)
      continue
    }
    if (!night) {
      bookSkipped.push(`${b.email} → ${b.nightTitle} (no night)`)
      continue
    }
    const existing = await prisma.booking.findUnique({
      where: { gameNightId_userId: { gameNightId: night.id, userId: user.id } },
    })
    if (existing) {
      if (existing.status !== 'CONFIRMED') {
        await prisma.booking.update({
          where: { id: existing.id },
          data: { status: 'CONFIRMED', cancelledAt: null, cancellationReason: null },
        })
        booked.push(`${user.displayName} → ${night.title} (reactivated)`)
      } else {
        bookSkipped.push(`${user.displayName} → ${night.title} (already)`)
      }
      continue
    }
    await prisma.booking.create({
      data: { gameNightId: night.id, userId: user.id, status: 'CONFIRMED' },
    })
    booked.push(`${user.displayName} → ${night.title}`)
  }

  const seedTitles = NIGHTS.map((n) => n.title)
  const inDb = await prisma.gameNight.findMany({
    where: { title: { in: seedTitles } },
    orderBy: { startsAt: 'asc' },
    include: {
      host: { select: { email: true, displayName: true } },
      bookings: {
        where: { status: 'CONFIRMED' },
        include: { user: { select: { email: true, displayName: true } } },
      },
    },
  })

  const fmt = (d) =>
    d.toLocaleString('sv-SE', { timeZone: 'Europe/Minsk', hour: '2-digit', minute: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit' })

  console.log(
    JSON.stringify(
      {
        database: dbName,
        host: { id: host.id, email: host.email, displayName: host.displayName },
        createdCount: created.length,
        skippedTitles: skipped,
        booked,
        bookSkipped,
        nights: inDb.map((n) => ({
          id: n.id,
          title: n.title,
          startsAtMinsk: fmt(n.startsAt),
          endsAtMinsk: n.endsAt ? fmt(n.endsAt) : null,
          price: Number(n.price),
          status: n.status,
          capacity: n.capacity,
          confirmedBookings: n.bookings.map((b) => b.user.displayName + ' <' + b.user.email + '>'),
        })),
        totals: {
          seedNightsInDb: inDb.length,
          confirmedOnSeedNights: inDb.reduce((s, n) => s + n.bookings.length, 0),
        },
      },
      null,
      2,
    ),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
