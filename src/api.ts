export type Span = { from: string; to: string }
export type Board = {
  now: string
  home: { id: string; person: string; tz: string }
  me: string
  members: { id: string; name: string; role: 'organizer' | 'helper' }[]
  state: 'on_plan' | 'held_over' | 'free_to_go' | 'not_needed' | 'unconfirmed'
  holder: string | null
  holder_since: string
  held_over_since: string | null
  expected: string | null
  expected_from: string | null
  offer: { id: number; from: string; to: string | null; note: string; offered_at: string } | null
  declined: { by: string; at: string } | null
  from: string
  to: string
  needed: [string, string][]
  needed_minutes: number
  open_minutes: number
  open: (Span & { falls_on: string | null })[]
  shifts: (Span & { id: number; member: string })[]
  custody: { member: string | null; from: string; to: string | null; beyond_plan: number; unoffered: boolean }[]
  needs: Need[]
}
export type Need = { dow: number; starts: string; ends: string }
export type Result = { ok: boolean; reason?: string; [k: string]: any }
/** The one door to the database. The demo and the deployed app each supply their own. */
export type Rpc = (name: string, args?: Record<string, unknown>) => Promise<any>

const SAY: Record<string, string> = {
  not_open: 'Somebody took some of those hours a moment ago. The list is up to date now.',
  too_long: 'One turn can be 24 hours at most.',
  empty_range: 'Those hours have already passed.',
  already_offered: 'There is already a handover waiting for an answer.',
  already_accepted: 'Somebody else got there first and has taken over.',
  already_withdrawn: 'This handover was taken back.',
  already_declined: 'This handover was already turned down.',
  not_holding: 'You are not the one on duty now.',
  not_for_you: 'This handover was offered to somebody else.',
  still_needed: 'Somebody is needed right now, so your turn can only end with a handover.',
  somebody_has_them: 'Somebody else has just said they are there.',
  already_yours: 'You are already the one on duty.',
  not_the_organizer: 'Only the person who set up this home can do that.',
  bad_invite: 'This invite link has expired or was mistyped. Ask for a new one.',
  home_full: 'This home already has 12 people.',
  too_many_homes: 'You can be in 5 homes at most.',
  already_over: 'Those hours are over, so they stay on the record.',
}
export const say = (reason?: string) => SAY[reason ?? ''] ?? 'That did not go through. Check your connection and try again.'

export const HOUR = 3_600_000
export const ms = (iso: string) => Date.parse(iso)
export function length(min: number) {
  const m = Math.round(min), h = Math.floor(m / 60), r = m % 60
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`
}
/** From one clock reading to another, so 3:00 to 3:28:40 is 28 minutes, as the clocks show it. */
export const between = (a: string, b: string) => length(Math.floor(ms(b) / 60000) - Math.floor(ms(a) / 60000))
const cache = new Map<string, Intl.DateTimeFormat>()
const fmt = (tz: string, o: Intl.DateTimeFormatOptions) => {
  const k = tz + JSON.stringify(o)
  if (!cache.has(k)) cache.set(k, new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }))
  return cache.get(k)!
}
export const clock = (t: string | number, tz: string) =>
  fmt(tz, { hour: 'numeric', minute: '2-digit' }).format(typeof t === 'number' ? t : ms(t)).replace(':00', '').replace(/\u202f/g, ' ')
const ymd = (t: number, tz: string) => fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
export function dayName(t: string | number, b: Board) {
  const x = typeof t === 'number' ? t : ms(t), tz = b.home.tz, now = ms(b.now)
  if (ymd(x, tz) === ymd(now, tz)) return 'Today'
  if (ymd(x, tz) === ymd(now + 24 * HOUR, tz)) return 'Tomorrow'
  return fmt(tz, { weekday: 'long' }).format(x)
}
export function spanText(s: Span, b: Board) {
  const tz = b.home.tz, d = dayName(s.from, b), night = +fmt(tz, { hour: 'numeric', hourCycle: 'h23' }).format(ms(s.from)) >= 18
  const day = d === 'Today' && night ? 'Tonight' : d
  const same = ymd(ms(s.from), tz) === ymd(ms(s.to) - 1, tz)
  const far = !same && ms(s.to) - ms(s.from) >= 24 * HOUR
  return `${day} ${clock(s.from, tz)} to ${far ? dayName(s.to, b) + ' ' : ''}${clock(s.to, tz)}`
}
/** The seven local days of the board, each as [start, end]. Days of 23 and 25 hours included. */
export function days(b: Board): [number, number][] {
  const out: [number, number][] = []; let a = ms(b.from); const end = ms(b.to)
  while (a < end && out.length < 7) {
    const today = ymd(a, b.home.tz); let z = a + 20 * HOUR
    while (ymd(z, b.home.tz) === today) z += HOUR / 4
    out.push([a, Math.min(z, end)]); a = z
  }
  return out
}

/** The words for "Ask the family". Names in full, and no "tomorrow", since it may be read later. */
export function askText(g: Board['open'][number], b: Board) {
  const tz = b.home.tz, now = ms(b.now), running = ms(g.from) <= now
  const who = b.members.find((m) => m.id === g.falls_on)?.name
  const day = (t: string) => fmt(tz, { weekday: 'long' }).format(ms(t))
  const when = ms(g.to) - ms(g.from) > 24 * HOUR ? `${running ? 'The time from now' : `The time from ${day(g.from)} ${clock(g.from, tz)}`} to ${day(g.to)} ${clock(g.to, tz)}`
    : running ? `Right now until ${clock(g.to, tz)}` : spanText(g, b).replace(/^Tomorrow/, day(g.from))
  return `${when} is open. ${who ? `It falls on ${who} unless one of us takes it.` : 'Can one of us take it?'}`
}
