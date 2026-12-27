// The sample home. Everything here is made up, and it lives only in this tab.
import { createEngine, type Engine } from './engine'
import type { Rpc } from '../api'

const files = import.meta.glob('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
export const migrationNames = Object.keys(files).sort().map((f) => f.split('/').pop()!)

export type Attack = { id: string; title: string; sql: string; plain: string; run: () => Promise<{ refused: boolean; text: string }> }
export type Demo = {
  rpc: (uid: string) => Rpc
  home: string
  hoursLeft: () => number
  passOneHour: () => Promise<void>
  attacks: Attack[]
}

export async function startDemo(): Promise<Demo> {
  const e: Engine = await createEngine(Object.keys(files).sort().map((f) => files[f]))
  for (const u of ['maya', 'ben', 'ruth', 'nina']) await e.addUser(u)

  // It is always between 3:12 and 4:11 in the afternoon at Leo's. We pick the time zone
  // where that is true right now, so no clock is faked.
  const now = new Date(), utc = now.getUTCHours() * 60 + now.getUTCMinutes()
  let offset = 0
  for (let o = -12; o <= 11; o++) { const m = (utc + o * 60 + 2880) % 1440; if (m >= 912 && m < 972) offset = o }
  const zone = (o: number) => `Etc/GMT${o > 0 ? '-' : '+'}${Math.abs(o)}`

  const all = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({ dow, starts: '00:00', ends: '00:00' }))
  const { home } = await e.rpc('maya', 'create_home', { p_person: 'Leo', p_tz: zone(offset), p_name: 'Maya', p_needs: all, p_here: true })
  const { code } = await e.rpc('maya', 'invite_code', { p_home: home })
  await e.rpc('ben', 'join_home', { p_code: code, p_name: 'Ben' })
  await e.rpc('ruth', 'join_home', { p_code: code, p_name: 'Ruth' })
  const next = await e.rpc('nina', 'create_home', { p_person: 'Another family', p_tz: 'UTC', p_name: 'Nina', p_needs: all, p_here: true })

  const local = new Date(now.getTime() + offset * 3_600_000)
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - offset * 3_600_000
  const at = (day: number, h: number) => new Date(midnight + (day * 24 + h) * 3_600_000).toISOString()
  // name, day, from, to. What is missing from this list is what the app is about.
  const plan: [string, number, number, number][] = [
    ['Maya', -2, 6, 14], ['Ben', -2, 14, 22], ['Ruth', -2, 22, 30],
    ['Maya', -1, 6, 14], ['Ruth', -1, 14, 21], ['Ben', -1, 21, 33],
    ['Maya', 0, 9, 15], ['Ben', 0, 15, 22],
    ['Maya', 1, 6, 14], ['Ruth', 1, 14, 20], ['Ben', 1, 20, 32],
    ['Ruth', 2, 8, 13], ['Maya', 2, 17, 24], ['Ben', 3, 0, 10], ['Ruth', 3, 10, 18], ['Maya', 3, 18, 31],
    ['Ben', 4, 12.5, 20], ['Ruth', 4, 20, 32], ['Maya', 5, 8, 16], ['Ben', 5, 16, 20],
    ['Ruth', 6, 2, 9], ['Maya', 6, 9, 17], ['Ben', 6, 17, 24],
  ]
  const really: [string, number, number][] = [
    ['Maya', -2, 6], ['Ben', -2, 14.1], ['Ruth', -2, 22.65], ['Maya', -1, 6.2], ['Ruth', -1, 14.05], ['Ben', -1, 21.75], ['Maya', 0, 9.15],
  ]
  await e.db.transaction(async (tx) => {
    const id = Object.fromEntries((await tx.query<{ id: string; name: string }>('select id, name from members where home_id = $1', [home])).rows.map((m) => [m.name, m.id]))
    for (const [n, d, a, b] of plan)
      await tx.query('insert into shifts (home_id, member_id, during) values ($1, $2, tstzrange($3, $4))', [home, id[n], at(d, a), at(d, b)])
    await tx.query('delete from custody where home_id = $1', [home])
    for (let i = 0; i < really.length; i++) {
      const [n, d, a] = really[i], end = really[i + 1]
      await tx.query('insert into custody (home_id, member_id, started_at, ended_at, previous_ended_at) values ($1, $2, $3, $4, $5)',
        [home, id[n], at(d, a), end ? at(end[1], end[2]) : null, i ? at(d, a) : null])
    }
  })

  let passed = 0
  const pretty = (s: string) => s.replace(/^ {8}/gm, '').trim()
  const attack = (n: string, title: string, plain: string, sql: string, uid?: string): Attack => ({
    id: n, title, plain, sql: pretty(sql),
    run: async () => {
      const real = sql.replaceAll(':leo', `'${home}'`).replaceAll(':other', `'${next.home}'`)
        .replaceAll(':ben', `(select id from members where home_id = '${home}' and name = 'Ben')`)
      try {
        if (uid) {
          const r = await e.as(uid, (tx) => tx.query(real))
          return { refused: r.rows.length === 0, text: `${r.rows.length} rows` }
        }
        await e.db.transaction((tx) => tx.exec(real).then(() => undefined))
        return { refused: false, text: 'It went through.' }
      } catch (x) { return { refused: true, text: 'ERROR: ' + (x as Error).message } }
    },
  })

  return {
    home,
    rpc: (uid) => (name, args) => e.rpc(uid, name, args),
    hoursLeft: () => Math.min(3, 14 - offset) - passed,
    // An hour passes: move every record an hour back, and the home one time zone on.
    // The times on the screen stay put and "now" moves.
    passOneHour: async () => {
      passed++
      await e.db.transaction(async (tx) => {
        await tx.exec(`set local session_replication_role = replica;
          update custody set started_at = started_at - interval '1 hour', ended_at = ended_at - interval '1 hour', previous_ended_at = previous_ended_at - interval '1 hour' where home_id = '${home}';
          update asks set during = tstzrange(lower(during) - interval '1 hour', upper(during) - interval '1 hour') where home_id = '${home}';
          update handoffs set offered_at = offered_at - interval '1 hour', answered_at = answered_at - interval '1 hour' where home_id = '${home}';
`)
        // Shifts touch each other, so moving them one by one would trip the exclusion constraint.
        await tx.exec(`create temp table s on commit drop as select * from shifts where home_id = '${home}';
          delete from shifts where home_id = '${home}';
          insert into shifts (id, home_id, member_id, during, created_at) overriding system value
            select id, home_id, member_id, tstzrange(lower(during) - interval '1 hour', upper(during) - interval '1 hour'), created_at from s;`)
        await tx.query('update homes set tz = $1 where id = $2', [zone(offset + passed), home])
      })
    },
    attacks: [
      attack('leave', 'Leave without a successor', 'In plain words: nobody can stop looking after Leo until somebody else has started.', `
        update custody set ended_at = clock_timestamp()
         where home_id = :leo and ended_at is null;`),
      attack('hole', 'Leave 20 minutes unaccounted for', 'In plain words: the record of who had Leo can have no missing minutes.', `
        with gone as (
          update custody set ended_at = clock_timestamp()
           where home_id = :leo and ended_at is null returning ended_at)
        insert into custody (home_id, member_id, started_at, previous_ended_at)
        select :leo, :ben, ended_at + interval '20 min',
               ended_at + interval '20 min' from gone;`),
      attack('two', 'Put two people in charge at once', 'In plain words: there is always one name to call, never two people who each think it is the other.', `
        insert into custody (home_id, member_id, started_at, previous_ended_at)
        select :leo, :ben, ended_at + interval '1 hour', null
          from custody where home_id = :leo and ended_at is not null limit 1;`),
      attack('twice', 'Book Ben twice for the same evening', 'In plain words: one person can\'t fill two shifts at the same time.', `
        insert into shifts (home_id, member_id, during)
        select home_id, member_id, during from shifts
         where home_id = :leo and member_id = :ben limit 1;`),
      attack('rewrite', 'Rewrite who was there yesterday', 'In plain words: what happened yesterday stays as it was.', `
        update custody set member_id = :ben
         where home_id = :leo and ended_at is not null;`),
      attack('read', "Read another family's home, signed in as Ben", 'In plain words: Ben sees his own family and nobody else\'s.', `
        select * from homes where id = :other;`, 'ben'),
    ],
  }
}
