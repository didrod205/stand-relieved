// Two people accept the same handover at the same time, over HTTP, on separate connections.
// Run it against a deployed preview backend. It creates three users and one home, and deletes the home.
//   AMPLIFY_BACKEND_URL=... AMPLIFY_BACKEND_PUBLISHABLE_KEY=... node scripts/race.mjs [rounds]
const API = process.env.AMPLIFY_BACKEND_URL, KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY, ROUNDS = +(process.argv[2] ?? 50)
if (!API || !KEY) throw new Error('Set AMPLIFY_BACKEND_URL and AMPLIFY_BACKEND_PUBLISHABLE_KEY')
const run = Date.now(), headers = { apikey: KEY, 'content-type': 'application/json', origin: process.env.APP_ORIGIN ?? new URL(API).origin }
async function person(name) {
  const email = `race-${name}-${run}@example.com`, password = crypto.randomUUID()
  const up = await fetch(API + '/auth/sign-up/email', { method: 'POST', headers, body: JSON.stringify({ email, password, name }) })
  if (!up.ok) throw new Error(`sign-up ${up.status} ${await up.text()}`)
  const cookie = up.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const { token } = await (await fetch(API + '/auth/token', { headers: { ...headers, cookie } })).json()
  return { email, rpc: async (fn, a) => {
    const r = await fetch(`${API}/rest/rpc/${fn}`, { method: 'POST', headers: { ...headers, authorization: 'Bearer ' + token }, body: JSON.stringify(a) })
    const j = await r.json(); if (!r.ok) throw new Error(`${fn} ${r.status} ${JSON.stringify(j)}`); return j } }
}
const people = [await person('one'), await person('two'), await person('three')]
const needs = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({ dow, starts: '00:00', ends: '00:00' }))
const { home } = await people[0].rpc('create_home', { p_person: 'Race', p_tz: 'UTC', p_name: 'one', p_needs: needs, p_here: true })
const { code } = await people[0].rpc('invite_code', { p_home: home })
await people[1].rpc('join_home', { p_code: code, p_name: 'two' }); await people[2].rpc('join_home', { p_code: code, p_name: 'three' })
let good = 0
try {
  for (let i = 0; i < ROUNDS; i++) {
    const b = await people[0].rpc('board', { p_home: home }), giver = b.members.findIndex((m) => m.id === b.holder)
    await people[giver].rpc('offer_handoff', { p_home: home })
    const offer = (await people[0].rpc('board', { p_home: home })).offer.id
    const out = await Promise.all(people.filter((_, k) => k !== giver).map((p) => p.rpc('answer_handoff', { p_handoff: offer, p_answer: 'accept' })))
    if (out.filter((x) => x.ok).length !== 1) throw new Error(`round ${i}: ${JSON.stringify(out)}`)
    good++
  }
} finally { await people[0].rpc('delete_home', { p_home: home }) }
console.log(`${good} of ${ROUNDS} rounds had exactly one winner. Test users to delete: ${people.map((p) => p.email).join(', ')}`)
