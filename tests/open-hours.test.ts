// The database subtracts ranges. This file counts minutes instead, with a clock from
// Intl rather than Postgres, and checks that both give the same open hours.
import { beforeAll, expect, test } from 'vitest'
import { engine, rng } from './setup'
import type { Engine } from '../src/local/engine'

const MIN = 60_000
let e: Engine
// NAIVE=1 swaps in the obvious one-line time zone conversion, to show that this test can fail.
const NAIVE = process.env.NAIVE === '1'
let wrong = 0
beforeAll(async () => {
  e = await engine()
  if (NAIVE) await e.db.exec(['wall_start', 'wall_end'].map((f) => `create or replace function private.${f}(p_local timestamp, p_tz text)
    returns timestamptz language sql stable set search_path = '' as $$ select p_local at time zone p_tz $$;`).join(''))
})

// [zone, first UTC day of the window, what happens in it]
const WINDOWS: [string, string, string][] = [
  ['America/New_York', '2027-03-13', 'clocks go forward'],
  ['America/New_York', '2026-10-31', 'clocks go back'],
  ['Europe/London', '2027-03-27', 'clocks go forward'],
  ['Europe/London', '2026-10-24', 'clocks go back'],
  ['Australia/Lord_Howe', '2027-04-03', 'half-hour change'],
  ['Australia/Lord_Howe', '2026-10-03', 'half-hour change'],
  ['Asia/Seoul', '2027-01-10', 'no change'],
  ['Asia/Kolkata', '2027-01-10', 'offset of 5:30'],
]
const PAD = 3 * 1440, LEN = 3 * 1440 // minutes scanned around, and inside, the window

const cache = new Map<string, number[]>()
/** Wall-clock reading of every minute, as minutes on a zone-less line. */
function wall(tz: string, day: string) {
  const key = tz + day
  if (!cache.has(key)) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    const t0 = Date.parse(day + 'T00:00Z') - PAD * MIN
    cache.set(key, Array.from({ length: LEN + 2 * PAD }, (_, i) => {
      const p = Object.fromEntries(f.formatToParts(t0 + i * MIN).map((x) => [x.type, +x.value]))
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / MIN
    }))
  }
  return cache.get(key)!
}
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

test('open hours equal a minute-by-minute count on random homes', async () => {
  const r = rng(20261227), pick = (n: number) => Math.floor(r() * n)
  const CASES = 480
  let minutes = 0, withGap = 0, touching = 0, pastMidnight = 0
  for (let c = 0; c < CASES; c++) {
    const [tz, day] = WINDOWS[c % WINDOWS.length]
    const w = wall(tz, day), t0 = Date.parse(day + 'T00:00Z')
    const flags = new Uint8Array(LEN)
    const needs: { dow: number; starts: number; ends: number }[] = []
    for (let i = 0, n = 1 + pick(5); i < n; i++) {
      // Lean towards the small hours, where the clock changes.
      const starts = r() < 0.4 ? pick(240) : pick(1440), ends = r() < 0.4 ? pick(240) : r() < 0.2 ? starts : pick(1440)
      if (ends <= starts) pastMidnight++
      needs.push({ dow: 1 + pick(7), starts, ends })
    }
    const firstDay = Math.floor(w[0] / 1440) + 1, lastDay = Math.floor(w[w.length - 1] / 1440) - 2
    for (const n of needs) for (let d = firstDay; d <= lastDay; d++) {
      if (((new Date(d * 1440 * MIN).getUTCDay() + 6) % 7) + 1 !== n.dow) continue
      const from = d * 1440 + n.starts, to = d * 1440 + n.ends + (n.ends <= n.starts ? 1440 : 0)
      let a = 0; while (w[a] < from) a++
      let b = w.length; while (w[b - 1] >= to) b--
      for (let i = Math.max(a, PAD); i < Math.min(b, PAD + LEN); i++) flags[i - PAD] = 1
    }
    const shifts: [number, number, number][] = []
    for (let m = 0; m < 3; m++) { // each person's shifts are laid end to end or apart, never overlapping
      let at = pick(900)
      while (at < LEN) {
        const len = 1 + pick(720)
        shifts.push([m, at, at + len]); at += len
        if (r() < 0.35) touching++; else at += 1 + pick(1500)
      }
    }
    for (const [, a, b] of shifts) flags.fill(0, a, Math.min(b, LEN))

    const got = await e.db.transaction(async (tx) => {
      const h = (await tx.query<{ id: string }>('insert into homes (person, tz) values ($1, $2) returning id', ['T', tz])).rows[0].id
      const ids: string[] = []
      for (const n of ['a', 'b', 'c']) ids.push((await tx.query<{ id: string }>('insert into members (home_id, name) values ($1, $2) returning id', [h, n])).rows[0].id)
      await tx.query(`insert into needs (home_id, dow, starts, ends) select $1, x.dow, x.starts, x.ends from jsonb_to_recordset($2) x(dow int, starts time, ends time)`,
        [h, needs.map((n) => ({ dow: n.dow, starts: hhmm(n.starts), ends: hhmm(n.ends) }))])
      await tx.query(`insert into shifts (home_id, member_id, during) select $1, x.m, tstzrange(x.a, x.b) from jsonb_to_recordset($2) x(m uuid, a timestamptz, b timestamptz)`,
        [h, shifts.map(([m, a, b]) => ({ m: ids[m], a: new Date(t0 + a * MIN), b: new Date(t0 + b * MIN) }))])
      const rows = (await tx.query<{ a: string; b: string }>(
        `select extract(epoch from lower(g))/60 as a, extract(epoch from upper(g))/60 as b from unnest(private.open_hours($1, tstzrange($2, $3))) g`,
        [h, new Date(t0), new Date(t0 + LEN * MIN)])).rows
      await tx.rollback()
      return rows
    })
    const have = new Uint8Array(LEN)
    for (const g of got as any[]) have.fill(1, +g.a - t0 / MIN, +g.b - t0 / MIN)
    const diff = flags.findIndex((v, i) => v !== have[i])
    if (diff >= 0 && NAIVE) { wrong++; continue }
    if (diff >= 0) throw new Error(`case ${c} ${tz} ${day} differs at minute ${diff}: ${JSON.stringify(needs)}`)
    minutes += LEN; if (flags.includes(1)) withGap++
  }
  if (NAIVE) { console.log(`RESULT naive conversion: ${wrong} of ${CASES} homes wrong`); return }
  console.log(`RESULT open-hours: ${CASES} random homes, ${minutes} minutes compared, 0 differences; ${withGap} homes had a gap, ${touching} back-to-back shifts, ${pastMidnight} rules past midnight`)
  expect(withGap).toBeGreaterThan(CASES / 2)
}, 300_000)

const wallSql = async (fn: string, local: string, tz: string) =>
  ((await e.db.query<{ t: Date }>(`select private.${fn}($1, $2) t`, [local, tz])).rows[0].t).toISOString()

test('clock changes: a skipped time is the jump, a repeated time keeps both passes', async () => {
  expect(await wallSql('wall_start', '2027-03-14 02:30', 'America/New_York')).toBe('2027-03-14T07:00:00.000Z')
  expect(await wallSql('wall_end', '2027-03-14 02:30', 'America/New_York')).toBe('2027-03-14T07:00:00.000Z')
  expect(await wallSql('wall_start', '2026-11-01 01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z')
  expect(await wallSql('wall_end', '2026-11-01 01:30', 'America/New_York')).toBe('2026-11-01T06:30:00.000Z')
  expect(await wallSql('wall_end', '2026-11-01 01:00', 'America/New_York')).toBe('2026-11-01T05:00:00.000Z')
})
