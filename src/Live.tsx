import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Screen, type Send } from './Screen'
import { Mark } from './Demo'
import { say, type Board, type Need } from './api'
import { backend, cloudRpc, configured } from './cloud'

const invited = () => location.pathname.match(/^\/join\/([0-9a-f-]{36})$/)?.[1] ?? null
const linked = () => location.pathname.match(/^\/open\/([0-9a-f-]{36})$/)?.[1] ?? null
const share: Send = async (text, code) => {
  const url = `${location.origin}/open/${code}`
  if (navigator.share) {
    try { await navigator.share({ text, url }); return 'Sent from your phone. You will see it here when somebody takes the hours.' }
    catch (e) { if ((e as Error).name === 'AbortError') return '' }
  }
  try { await navigator.clipboard.writeText(`${text} ${url}`); return 'Copied. Paste it into your family chat.' }
  catch { return `Copy this into your family chat: ${text} ${url}` }
}
const text = (e: FormEvent<HTMLFormElement>, k: string) => String(new FormData(e.currentTarget).get(k) ?? '').trim()

function Shell({ children, who, out }: { children: ReactNode; who?: string; out?: () => void }) {
  return <main className="live"><header><a className="brand" href="/"><Mark /> Stand Relieved</a>
    {who && <span>{who} <button className="link" onClick={out}>Sign out</button></span>}</header>{children}
    <footer>Not for emergencies, and not a medical device. If somebody may be in danger, call your local emergency number.</footer></main>
}

export function LivePage() {
  const [user, setUser] = useState<{ id: string; name?: string } | null | undefined>(undefined)
  const [homes, setHomes] = useState<{ id: string; person: string }[] | null>(null)
  const [home, setHome] = useState<string | null>(null)
  const [error, setError] = useState('')
  const code = invited()
  const [ask, setAsk] = useState(linked)
  const [lost, setLost] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await backend().from('homes').select('id, person').order('created_at')
    if (error) return setError(say())
    // A link from a family chat opens the home it belongs to, if this person is in it.
    const code = linked(), to = code ? await cloudRpc('open_ask', { p_code: code }).catch(() => undefined) : undefined
    if (code && to === null) { setLost(true); setAsk(null); history.replaceState(null, '', '/app') }
    setError(''); setHomes(data as any); setHome((h) => to?.home ?? h ?? (data as any)[0]?.id ?? null)
  }, [])
  useEffect(() => { if (configured) backend().auth.getSession().then(({ data }: any) => setUser(data?.session?.user ?? null)) }, [])
  useEffect(() => { if (user) load() }, [user, load])

  if (!configured) return <Shell><section className="card"><h1>Real homes aren't connected in this build</h1>
    <p>This copy was built without an Amplify backend address, so there is nowhere to sign in. The sample home works without one.</p>
    <a className="button" href="/">Open the sample home</a></section></Shell>
  if (user === undefined) return <Shell><p className="wait">Checking sign-in.</p></Shell>
  if (!user) return <Shell><SignIn joining={Boolean(code)} asked={Boolean(ask)} done={setUser} /></Shell>

  const out = async () => { await backend().auth.signOut(); location.href = '/app' }
  const enter = (id: string) => { history.replaceState(null, '', '/app'); setHome(id); load() }
  return (
    <Shell who={user.name} out={out}>
      {error && <p className="problem" role="alert">{error} <button className="link" onClick={load}>Try again</button></p>}
      {lost && <p className="problem" role="status">That link doesn't open anything for this account. It works only for people who are already in the home. <button className="link" onClick={() => setLost(false)}>OK</button></p>}
      {code ? <Join code={code} name={user.name ?? ''} done={enter} />
        : homes === null ? <p className="wait">Loading.</p>
        : home ? <Home key={home} id={home} homes={homes} ask={ask} askDone={() => { setAsk(null); history.replaceState(null, '', '/app') }} pick={setHome} gone={() => { setHome(null); load() }} />
        : <Create name={user.name ?? ''} done={enter} />}
    </Shell>
  )
}

function SignIn({ joining, asked, done }: { joining: boolean; asked: boolean; done: (u: any) => void }) {
  const [fresh, setFresh] = useState(!asked), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError('')
    const email = text(e, 'email'), password = String(new FormData(e.currentTarget).get('password')), name = text(e, 'name')
    const { data, error } = await (fresh ? backend().auth.signUp.email({ email, password, name }) : backend().auth.signIn.email({ email, password })) as any
    setBusy(false)
    if (error) return setError(({ PASSWORD_TOO_SHORT: 'That password is too short.', INVALID_EMAIL_OR_PASSWORD: "That email and password don't match.",
      USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'This email already has an account. Sign in instead.' } as any)[error.code] ?? "We couldn't reach the server. Try again in a minute.")
    if (data?.user) done(data.user)
  }
  return (
    <form className="card" onSubmit={submit}>
      <h1>{fresh ? (joining ? 'Create an account to join' : 'Create an account') : 'Sign in'}</h1>
      {asked && <p>Somebody in your family sent you this link. Sign in to see it.</p>}
      {fresh && <label>Your name, as the others know you<input name="name" required maxLength={40} autoComplete="given-name" /></label>}
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password<input name="password" type="password" required minLength={8} autoComplete={fresh ? 'new-password' : 'current-password'} /></label>
      {error && <p className="problem" role="alert">{error}</p>}
      <button className="main" disabled={busy}>{fresh ? 'Create account' : 'Sign in'}</button>
      <button type="button" className="link" onClick={() => { setFresh(!fresh); setError('') }}>{fresh ? 'I already have an account' : 'I need an account'}</button>
    </form>
  )
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
function NeedsFields({ start }: { start: Need[] }) {
  const [all, setAll] = useState(start.length === 0 || (start.length === 7 && start.every((n) => n.starts.slice(0, 5) === n.ends.slice(0, 5))))
  return <fieldset><legend>When must somebody be there?</legend>
    <label className="check"><input type="radio" name="all" value="yes" checked={all} onChange={() => setAll(true)} /> Day and night, every day</label>
    <label className="check"><input type="radio" name="all" value="no" checked={!all} onChange={() => setAll(false)} /> Only at certain hours</label>
    {!all && <><div className="dow">{DAYS.map((d, i) => { const n = start.find((x) => x.dow === i + 1)
      return <div key={d}><label className="check"><input type="checkbox" name={`d${i}`} defaultChecked={!start.length || Boolean(n)} /> {d}</label>
        <input type="time" aria-label={`${d} from`} name={`a${i}`} defaultValue={n?.starts.slice(0, 5) ?? '20:00'} /><input type="time" aria-label={`${d} until`} name={`b${i}`} defaultValue={n?.ends.slice(0, 5) ?? '08:00'} /></div> })}</div>
      <p className="fine">If the end is earlier than the start, it runs past midnight.</p></>}
  </fieldset>
}
function readNeeds(f: FormData): Need[] {
  if (f.get('all') === 'yes') return DAYS.map((_, i) => ({ dow: i + 1, starts: '00:00', ends: '00:00' }))
  return DAYS.flatMap((_, i) => f.get(`d${i}`) && f.get(`a${i}`) && f.get(`b${i}`) ? [{ dow: i + 1, starts: String(f.get(`a${i}`)), ends: String(f.get(`b${i}`)) }] : [])
}

function Create({ name, done }: { name: string; done: (id: string) => void }) {
  const [error, setError] = useState('')
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  return (
    <form className="card" onSubmit={async (e) => { e.preventDefault(); const f = new FormData(e.currentTarget)
      try { const r = await cloudRpc('create_home', { p_person: f.get('person'), p_tz: tz, p_name: f.get('name'), p_needs: readNeeds(f), p_here: f.get('here') === 'on' })
        r.ok ? done(r.home) : setError(say(r.reason)) } catch { setError(say()) } }}>
      <h1>Set up a home</h1>
      <label>Who are you looking after? A first name or nickname is enough.<input name="person" required maxLength={60} /></label>
      <label>Your name, as the others know you<input name="name" required maxLength={40} defaultValue={name} /></label>
      <NeedsFields start={[]} />
      <label className="check"><input type="checkbox" name="here" /> I am with them right now</label>
      <p className="fine">Times are in {tz.replace('_', ' ')}. Please don't write medical details here.</p>
      {error && <p className="problem" role="alert">{error}</p>}
      <button className="main">Set up this home</button>
    </form>
  )
}

function Join({ code, name, done }: { code: string; name: string; done: (id: string) => void }) {
  const [error, setError] = useState('')
  return <form className="card" onSubmit={async (e) => { e.preventDefault(); const n = text(e, 'name')
    try { const r = await cloudRpc('join_home', { p_code: code, p_name: n }); r.ok ? done(r.home) : setError(say(r.reason)) } catch { setError(say()) } }}>
    <h1>Join this home</h1><p>Everybody in the home will see your name and the hours you take.</p>
    <label>Your name, as the others know you<input name="name" required maxLength={40} defaultValue={name} /></label>
    {error && <p className="problem" role="alert">{error}</p>}
    <button className="main">Join</button></form>
}

function Home({ id, homes, ask, askDone, pick, gone }: { id: string; homes: { id: string; person: string }[]; ask: string | null; askDone: () => void; pick: (id: string | null) => void; gone: () => void }) {
  const [b, setB] = useState<Board | null>(null)
  const [stale, setStale] = useState(false)
  const refresh = useCallback(async () => {
    try { const x = await cloudRpc('board', { p_home: id }); if (!x) return gone(); setB(x); setStale(false) }
    catch (e) { setStale(true); throw e }
  }, [id])
  useEffect(() => {
    // Ask often only while somebody is looking. A forgotten tab must not keep the backend awake.
    let t: ReturnType<typeof setTimeout>, quiet = Date.now()
    const awake = () => { quiet = Date.now() }
    const loop = async () => {
      if (!document.hidden) await refresh().catch(() => {})
      const idle = Date.now() - quiet
      if (idle < 15 * 60_000) t = setTimeout(loop, idle < 2 * 60_000 ? 5_000 : 30_000)
      else setStale(true)
    }
    const back = () => { if (!document.hidden) { awake(); clearTimeout(t); loop() } }
    loop(); addEventListener('pointerdown', awake); document.addEventListener('visibilitychange', back)
    return () => { clearTimeout(t); removeEventListener('pointerdown', awake); document.removeEventListener('visibilitychange', back) }
  }, [refresh])
  if (!b) return <p className="wait">{stale ? "We can't reach the server, so we don't know who is on now. Call and ask." : 'Loading.'}</p>
  const organizer = b.members.find((m) => m.id === b.me)?.role === 'organizer'
  return <>
    {stale && <p className="problem" role="alert">This may be out of date. Last checked {new Date(b.now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. <button className="link" onClick={() => refresh().catch(() => {})}>Check now</button></p>}
    {homes.length > 1 && <nav>{homes.map((h) => <button key={h.id} aria-pressed={h.id === id} onClick={() => pick(h.id)}>{h.person}</button>)}</nav>}
    <Screen b={b} rpc={cloudRpc} refresh={refresh} send={share} asked={ask} askedDone={askDone} />
    {organizer && <Settings b={b} refresh={refresh} gone={gone} />}
  </>
}

function Settings({ b, refresh, gone }: { b: Board; refresh: () => Promise<void>; gone: () => void }) {
  const [link, setLink] = useState(''), [note, setNote] = useState(''), [sure, setSure] = useState(false)
  const run = async (fn: string, a: any = {}) => { try { const r = await cloudRpc(fn, { p_home: b.home.id, ...a }); if (!r.ok) setNote(say(r.reason)); return r } catch { setNote(say()); return { ok: false } } }
  return <section className="settings">
    <div><h3>Invite somebody</h3>
      {link ? <><input readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} />
        <button onClick={() => navigator.clipboard.writeText(link).then(() => setNote('Link copied.'), () => setNote('Select the link and copy it.'))}>Copy link</button>
        <p className="fine">Anybody with this link can join for 7 days. Send it only to people you trust.</p></>
        : <button className="main" onClick={async () => { const r: any = await run('invite_code'); if (r.ok) setLink(`${location.origin}/join/${r.code}`) }}>Make an invite link</button>}
    </div>
    <form onSubmit={async (e) => { e.preventDefault(); const r = await run('set_needs', { p_needs: readNeeds(new FormData(e.currentTarget)) }); if (r.ok) { setNote('Hours saved.'); refresh() } }}>
      <NeedsFields start={b.needs} /><button>Save these hours</button></form>
    <div><h3>Delete this home</h3><p className="fine">This removes the rota and the record for everybody. It can't be undone.</p>
      {sure ? <button className="main" onClick={async () => { if ((await run('delete_home')).ok) gone() }}>Yes, delete {b.home.person}'s home</button>
        : <button onClick={() => setSure(true)}>Delete this home</button>}</div>
    {note && <p role="status">{note}</p>}
  </section>
}
