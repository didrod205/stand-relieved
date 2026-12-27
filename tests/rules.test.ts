import { beforeEach, expect, test } from 'vitest'
import { ALL_DAY, engine, rng } from './setup'
import { askText } from '../src/api'
import type { Engine } from '../src/local/engine'

let e: Engine, home: string, other: string
const id: Record<string, string> = {}
const later = (min: number) => new Date(Math.floor(Date.now() / 60000) * 60000 + min * 60000).toISOString()
const board = (who = 'maya') => e.rpc(who, 'board', { p_home: home })
const sqlFails = async (sql: string, pattern: RegExp) => {
  await expect(e.db.transaction((tx) => tx.exec(sql).then(() => undefined))).rejects.toThrow(pattern)
}

beforeEach(async () => {
  e = await engine()
  for (const u of ['maya', 'ben', 'ruth', 'stranger']) await e.addUser(u)
  home = (await e.rpc('maya', 'create_home', { p_person: 'Leo', p_tz: 'America/New_York', p_name: 'Maya', p_needs: ALL_DAY, p_here: true })).home
  const { code } = await e.rpc('maya', 'invite_code', { p_home: home })
  await e.rpc('ben', 'join_home', { p_code: code, p_name: 'Ben' })
  await e.rpc('ruth', 'join_home', { p_code: code, p_name: 'Ruth' })
  for (const m of (await board()).members) id[m.name.toLowerCase()] = m.id
  other = (await e.rpc('stranger', 'create_home', { p_person: 'Someone else', p_tz: 'Asia/Seoul', p_name: 'X', p_needs: ALL_DAY, p_here: true })).home
})

test('offering changes nothing: the giver holds until the other accepts', async () => {
  expect(await e.rpc('maya', 'offer_handoff', { p_home: home, p_to: id.ben, p_note: 'Lunch at one' })).toEqual({ ok: true })
  let b = await board('ben')
  expect(b.holder).toBe(id.maya); expect(b.offer.to).toBe(id.ben)
  expect((await e.rpc('ruth', 'answer_handoff', { p_handoff: b.offer.id, p_answer: 'accept' })).reason).toBe('not_for_you')
  expect((await e.rpc('maya', 'answer_handoff', { p_handoff: b.offer.id, p_answer: 'accept' })).reason).toBe('not_for_you')
  expect((await e.rpc('stranger', 'answer_handoff', { p_handoff: b.offer.id, p_answer: 'accept' })).reason).toBe('not_a_member')
  expect((await board()).holder).toBe(id.maya)
  expect(await e.rpc('ben', 'answer_handoff', { p_handoff: b.offer.id, p_answer: 'accept' })).toEqual({ ok: true })
  b = await board(); expect(b.holder).toBe(id.ben); expect(b.offer).toBeNull(); expect(b.custody[1].to).toBe(b.custody[0].from)
})

test('two accepts of one offer: one wins, whichever order they are queued in', async () => {
  for (let i = 0; i < 100; i++) {
    const giver = (await board()).holder, names = ['maya', 'ben', 'ruth'].filter((n) => id[n] !== giver)
    const holder = ['maya', 'ben', 'ruth'].find((n) => id[n] === giver)!
    await e.rpc(holder, 'offer_handoff', { p_home: home })
    const o = (await board()).offer.id
    if (i % 2) names.reverse()
    const out = await Promise.all(names.map((n) => e.rpc(n, 'answer_handoff', { p_handoff: o, p_answer: 'accept' })))
    expect(out.filter((x) => x.ok).length).toBe(1)
    expect(out.find((x) => !x.ok).reason).toBe('already_accepted')
  }
  const n = await e.db.query<any>('select count(*)::int n from custody where home_id = $1', [home])
  expect(n.rows[0].n).toBe(101)
}, 60_000) // 100 rounds: slower than the default 5 seconds on a busy computer

test('decline and withdraw leave the giver in charge', async () => {
  await e.rpc('maya', 'offer_handoff', { p_home: home, p_to: id.ben })
  expect((await e.rpc('maya', 'offer_handoff', { p_home: home, p_to: id.ruth })).reason).toBe('already_offered')
  await e.rpc('ben', 'answer_handoff', { p_handoff: (await board()).offer.id, p_answer: 'decline' })
  let b = await board(); expect([b.holder, b.declined.by, b.offer]).toEqual([id.maya, id.ben, null])
  await e.rpc('maya', 'offer_handoff', { p_home: home, p_to: id.ben })
  const o = (await board()).offer.id
  await e.rpc('maya', 'answer_handoff', { p_handoff: o, p_answer: 'withdraw' })
  expect((await e.rpc('ben', 'answer_handoff', { p_handoff: o, p_answer: 'accept' })).reason).toBe('already_withdrawn')
  expect((await board()).holder).toBe(id.maya)
})

test('nobody can walk away while needed; standing down works when nobody is', async () => {
  expect((await e.rpc('maya', 'stand_down', { p_home: home })).reason).toBe('still_needed')
  expect((await e.rpc('ben', 'stand_down', { p_home: home })).reason).toBe('not_holding')
  await e.rpc('maya', 'set_needs', { p_home: home, p_needs: [] })
  expect((await board()).state).toBe('free_to_go')
  expect(await e.rpc('maya', 'stand_down', { p_home: home })).toEqual({ ok: true })
  expect((await board()).state).toBe('not_needed')
  await e.rpc('maya', 'set_needs', { p_home: home, p_needs: ALL_DAY })
  expect((await board()).state).toBe('unconfirmed')
  expect(await e.rpc('ben', 'start_watch', { p_home: home })).toEqual({ ok: true })
  expect((await e.rpc('ruth', 'start_watch', { p_home: home })).reason).toBe('somebody_has_them')
  expect((await board()).holder).toBe(id.ben)
})

test('taking over from somebody who cannot answer works, and the record says so', async () => {
  await e.rpc('maya', 'offer_handoff', { p_home: home, p_to: id.ruth })
  expect((await e.rpc('ben', 'start_watch', { p_home: home })).reason).toBe('somebody_has_them')
  expect((await e.rpc('maya', 'start_watch', { p_home: home, p_instead: true })).reason).toBe('already_yours')
  expect((await e.rpc('stranger', 'start_watch', { p_home: home, p_instead: true })).reason).toBe('not_a_member')
  // Even when the account of the person on duty is gone.
  await e.db.query(`delete from auth."user" where id = 'maya'`)
  expect(await e.rpc('ben', 'start_watch', { p_home: home, p_instead: true })).toEqual({ ok: true })
  const b = await board('ben')
  expect([b.holder, b.offer, b.custody[0].unoffered, b.custody[1].unoffered]).toEqual([id.ben, null, true, false])
})

test('an open stretch falls on whoever is there when it starts', async () => {
  let b = await board()
  expect(b.open.length).toBe(1); expect(b.open[0].falls_on).toBe(id.maya)
  await e.rpc('maya', 'take_hours', { p_home: home, p_from: later(0), p_to: later(60) })
  await e.rpc('ben', 'take_hours', { p_home: home, p_from: later(60), p_to: later(180) })
  await e.rpc('ruth', 'take_hours', { p_home: home, p_from: later(300), p_to: later(360) })
  b = await board()
  expect(b.state).toBe('on_plan')
  expect(b.open.map((o: any) => o.falls_on)).toEqual([id.ben, id.ruth])
  expect((Date.parse(b.open[0].to) - Date.parse(b.open[0].from)) / 60000).toBe(120)
})

test('hours: only open ones, only for yourself, and giving back reopens them', async () => {
  const t = { p_home: home, p_from: later(60), p_to: later(180) }
  expect(await e.rpc('ben', 'take_hours', t)).toEqual({ ok: true, taken: 1 })
  expect((await e.rpc('ruth', 'take_hours', t)).reason).toBe('not_open')
  expect((await e.rpc('ruth', 'take_hours', { ...t, p_from: later(179), p_to: later(200) })).reason).toBe('not_open')
  expect(await e.rpc('ruth', 'take_hours', { ...t, p_from: later(180), p_to: later(200) })).toEqual({ ok: true, taken: 1 })
  expect((await e.rpc('ben', 'take_hours', { ...t, p_from: later(300), p_to: later(300 + 1441) })).reason).toBe('too_long')
  expect((await e.rpc('stranger', 'take_hours', t)).reason).toBe('not_a_member')
  const b = await board(), mine = b.shifts.find((s: any) => s.member === id.ben)
  expect((await e.rpc('ruth', 'give_back', { p_shift: mine.id })).reason).toBe('not_yours')
  expect(await e.rpc('ben', 'give_back', { p_shift: mine.id })).toEqual({ ok: true })
  expect((await board()).open_minutes).toBe(b.open_minutes + 120)
})

test('repeating keeps the wall-clock hours across a clock change and skips weeks that are taken', async () => {
  // The next time the clocks change in New York, whenever this runs: start 1 week before it.
  const row = (await e.db.query<any>(`select (d at time zone 'America/New_York') as a from generate_series(date_trunc('day', now() at time zone 'America/New_York') + interval '1 day', now() at time zone 'UTC' + interval '330 days', '1 day') d
    where (d at time zone 'America/New_York') + interval '24 h' <> (d + interval '1 day') at time zone 'America/New_York' limit 1`)).rows[0]
  const change = (row.a as Date).getTime(), h = 3600000
  const wall = (t: number) => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })
  const from = change - 6 * 24 * h + 18 * h, to = from + 3 * h
  await e.db.query('insert into shifts (home_id, member_id, during) select $1, $2, tstzrange($3::timestamptz, $4::timestamptz)', [home, id.ruth, new Date(from + 14 * 24 * h), new Date(from + 14 * 24 * h + 2 * h)])
  const r = await e.rpc('ben', 'take_hours', { p_home: home, p_from: new Date(from), p_to: new Date(to), p_weeks: 4 })
  expect(r).toEqual({ ok: true, taken: 3 })
  const got = (await e.db.query<any>('select lower(during) a, upper(during) b from shifts where member_id = $1 order by 1', [id.ben])).rows
  for (const g of got) expect([wall(+g.a), wall(+g.b)]).toEqual([wall(from), wall(to)])
  expect(+got[1].a - +got[0].a).not.toBe(7 * 24 * h) // the elapsed week was 167 or 169 hours
})

test('ask the family: the link opens open hours for members and nothing for anybody else', async () => {
  const from = later(120), to = later(600)
  const r = await e.rpc('maya', 'ask_family', { p_home: home, p_from: from, p_to: to })
  expect(r.ok).toBe(true); expect(Object.keys(r).sort()).toEqual(['code', 'ok'])
  expect((await e.rpc('ben', 'ask_family', { p_home: home, p_from: from, p_to: to })).code).toBe(r.code)
  const span = (o: any) => o.open.map((s: any) => [new Date(s.from).toISOString(), new Date(s.to).toISOString()])
  let a = await e.rpc('ruth', 'open_ask', { p_code: r.code })
  expect(a.home).toBe(home); expect(span(a)).toEqual([[from, to]])
  // A stranger's answer to a real code is the answer to a made-up one.
  expect(await e.rpc('stranger', 'open_ask', { p_code: r.code })).toBeNull()
  expect(await e.rpc('stranger', 'open_ask', { p_code: '00000000-0000-4000-8000-000000000000' })).toBeNull()
  await expect(e.rpc(null, 'open_ask', { p_code: r.code })).rejects.toThrow(/permission denied/)
  await expect(e.as('maya', (tx) => tx.query('select * from public.asks'))).rejects.toThrow(/permission denied/)
  expect((await e.rpc('stranger', 'ask_family', { p_home: home, p_from: from, p_to: to })).reason).toBe('not_a_member')
  // The middle goes: what is left is two pieces. Then all of it.
  await e.rpc('ben', 'take_hours', { p_home: home, p_from: later(240), p_to: later(300) })
  a = await e.rpc('ruth', 'open_ask', { p_code: r.code }); expect(span(a)).toEqual([[from, later(240)], [later(300), to]])
  for (const [f, t] of span(a)) expect((await e.rpc('ruth', 'take_hours', { p_home: home, p_from: f, p_to: t })).ok).toBe(true)
  expect(await e.rpc('maya', 'open_ask', { p_code: r.code })).toEqual({ home, over: false, open: [] })
  expect((await e.rpc('maya', 'ask_family', { p_home: home, p_from: from, p_to: to })).reason).toBe('not_open')
  await e.db.query('update asks set during = tstzrange($1::timestamptz, $2::timestamptz)', [later(-120), later(-60)])
  expect((await e.rpc('ruth', 'open_ask', { p_code: r.code })).over).toBe(true)
  await e.rpc('maya', 'delete_home', { p_home: home })
  expect(await e.rpc('ruth', 'open_ask', { p_code: r.code })).toBeNull()
})

test('ask the family: two people take the same link, one gets it', async () => {
  const t = { p_home: home, p_from: later(120), p_to: later(600) }
  await e.rpc('maya', 'ask_family', t)
  const out = await Promise.all(['ben', 'ruth'].map((u) => e.rpc(u, 'take_hours', t)))
  expect(out.map((x) => x.ok).sort()).toEqual([false, true]); expect(out.find((x) => !x.ok).reason).toBe('not_open')
})

test('ask the family: the words name who it falls on, and never say tomorrow', async () => {
  await e.rpc('maya', 'take_hours', { p_home: home, p_from: later(0), p_to: later(24 * 60) })
  await e.rpc('ben', 'take_hours', { p_home: home, p_from: later(27 * 60), p_to: later(40 * 60) })
  const b = await board()
  expect(askText(b.open[0], b)).toMatch(/^[A-Z][a-z]+day .* is open\. It falls on Maya unless one of us takes it\.$/)
  expect(askText({ ...b.open[0], falls_on: null }, b)).toMatch(/Can one of us take it\?$/)
  expect(askText(b.open[1], b)).toMatch(/It falls on Ben/)
})

test('held over: time past the plan is counted for the person who stayed', async () => {
  // Shift the record 3 h into the past, as the owner: Maya planned for the first 2 h only.
  await e.db.exec(`begin; set local session_replication_role = replica;
    update custody set started_at = started_at - interval '3 hours' where home_id = '${home}';
    insert into shifts (home_id, member_id, during) values
     ('${home}', '${id.maya}', tstzrange(now() - interval '3 hours', now() - interval '1 hour')),
     ('${home}', '${id.ben}', tstzrange(now() - interval '1 hour', now() + interval '4 hours')); commit;`)
  const b = await board()
  expect([b.state, b.holder, b.expected]).toEqual(['held_over', id.maya, id.ben])
  expect(Math.round((Date.parse(b.now) - Date.parse(b.held_over_since)) / 60000)).toBe(60)
  expect(b.custody[0].beyond_plan).toBe(60)
})

test('even the database owner cannot store a hole, an overlap, or an exit with no successor', async () => {
  await sqlFails(`update custody set ended_at = clock_timestamp() where home_id = '${home}' and ended_at is null`, /custody_must_stay_open/)
  await sqlFails(`with c as (update custody set ended_at = clock_timestamp() where home_id = '${home}' and ended_at is null returning ended_at)
    insert into custody (home_id, member_id, started_at, previous_ended_at) select '${home}', '${id.ben}', ended_at + interval '20 min', ended_at + interval '20 min' from c`, /custody_no_hole/)
  await sqlFails(`with c as (update custody set ended_at = clock_timestamp() where home_id = '${home}' and ended_at is null returning ended_at)
    insert into custody (home_id, member_id, started_at, previous_ended_at) select '${home}', '${id.ben}', ended_at + interval '20 min', ended_at from c`, /custody_starts_where_the_last_ended/)
  await sqlFails(`insert into custody (home_id, member_id, started_at) values ('${home}', '${id.ben}', now())`, /custody_one/)
  await sqlFails(`insert into shifts (home_id, member_id, during) values ('${home}', '${id.ben}', tstzrange(now(), now() + interval '2 h')), ('${home}', '${id.ben}', tstzrange(now() + interval '1 h', now() + interval '3 h'))`, /one_person_one_place/)
  await sqlFails(`update custody set member_id = '${id.ben}' where home_id = '${home}'`, /custody_is_a_record/)
  await sqlFails(`insert into custody (home_id, member_id, started_at) select '${other}', '${id.ben}', now()`, /custody|foreign key/)
})

test('another home is invisible, and no table can be written directly', async () => {
  for (const t of ['homes', 'needs', 'shifts', 'custody', 'handoffs']) {
    const col = t === 'homes' ? 'id' : 'home_id'
    const rows = await e.as('stranger', (tx) => tx.query(`select ${col} from public.${t} where ${col} = '${home}'`))
    expect(rows.rows.length).toBe(0)
    await expect(e.as('maya', (tx) => tx.query(`delete from public.${t}`))).rejects.toThrow(/permission denied/)
    await expect(e.as(null, (tx) => tx.query(`select ${col} from public.${t}`))).rejects.toThrow(/permission denied/)
  }
  expect((await e.as('stranger', (tx) => tx.query(`select id from public.members where home_id = '${home}'`))).rows.length).toBe(0)
  await expect(e.as('maya', (tx) => tx.query('select user_id from public.members'))).rejects.toThrow(/permission denied/)
  await expect(e.as('maya', (tx) => tx.query('select * from public.invites'))).rejects.toThrow(/permission denied/)
  await expect(e.as('maya', (tx) => tx.query(`select private.pass_custody('${home}', '${id.ben}')`))).rejects.toThrow(/permission denied/)
  expect(await e.rpc('stranger', 'board', { p_home: home })).toBeNull()
  for (const [fn, a] of Object.entries({ offer_handoff: {}, stand_down: {}, start_watch: {}, set_needs: { p_needs: [] }, invite_code: {}, delete_home: {} }))
    expect((await e.rpc('stranger', fn, { p_home: home, ...a })).ok).toBe(false)
  await expect(e.rpc(null, 'board', { p_home: home })).rejects.toThrow(/permission denied/)
  expect((await e.rpc('ben', 'delete_home', { p_home: home })).reason).toBe('not_the_organizer')
  expect(await e.rpc('maya', 'delete_home', { p_home: home })).toEqual({ ok: true })
  expect((await e.db.query<any>('select count(*)::int n from custody where home_id = $1', [home])).rows[0].n).toBe(0)
})

test('random walk: whatever people press, the chain has no hole and one open row', async () => {
  const r = rng(7), who = ['maya', 'ben', 'ruth', 'stranger'], pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]
  let ok = 0, refused = 0
  const STEPS = 600
  for (let i = 0; i < STEPS; i++) {
    const u = pick(who), last = (await e.db.query<any>('select max(id)::int m from handoffs')).rows[0].m ?? 0
    const a = Math.floor(r() * 6000), call: [string, any] = pick([
      ['offer_handoff', { p_home: home, p_to: pick([null, id.maya, id.ben, id.ruth]) }],
      ['answer_handoff', { p_handoff: Math.max(1, last - Math.floor(r() * 2)), p_answer: pick(['accept', 'accept', 'decline', 'withdraw']) }],
      ['stand_down', { p_home: home }], ['start_watch', { p_home: home, p_instead: r() < 0.5 }],
      ['take_hours', { p_home: home, p_from: later(a), p_to: later(a + Math.floor(r() * 900)) }],
      ['set_needs', { p_home: home, p_needs: r() < 0.5 ? ALL_DAY : [] }],
      ['ask_family', { p_home: home, p_from: later(a), p_to: later(a + 60) }],
      ['give_back', { p_shift: 1 + Math.floor(r() * 40) }],
    ] as [string, any][])
    ;(await e.rpc(u, call[0], call[1])).ok ? ok++ : refused++
    const c = (await e.db.query<any>(`select count(*) filter (where ended_at is null)::int open,
       count(*) filter (where prev is distinct from started_at and prev is not null)::int holes from
       (select *, lag(ended_at) over (order by started_at) prev from custody where home_id = $1) x`, [home])).rows[0]
    if (c.open !== 1 || c.holes !== 0) throw new Error(`step ${i} ${u} ${call[0]} broke the chain`)
  }
  const links = (await e.db.query<any>('select count(*)::int n from custody where home_id = $1', [home])).rows[0].n
  console.log(`RESULT random walk: ${STEPS} calls, ${ok} accepted, ${refused} refused, ${links} custody rows, 0 holes, 1 open row after every call`)
}, 120_000)
