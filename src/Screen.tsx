import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { HOUR, askText, between, clock, dayName, days, length, ms, say, spanText, type Board, type Result, type Rpc, type Span } from './api'

const HALF = HOUR / 2

/** How a message leaves the app. Returns what to tell the sender, or '' if they changed their mind. */
export type Send = (text: string, code: string) => Promise<string>

export function Screen({ b, rpc, refresh, send, asked, askedDone, compact }: { b: Board; rpc: Rpc; refresh: () => Promise<void>
  send: Send; asked?: string | null; askedDone?: () => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [news, setNews] = useState('')
  const [taking, setTaking] = useState<Span | null>(null)
  const [asking, setAsking] = useState<{ text: string; code: string } | null>(null)
  const name = (id: string | null) => (id === b.me ? 'you' : b.members.find((m) => m.id === id)?.name ?? 'Somebody')

  async function act(fn: string, args: Record<string, unknown>) {
    setBusy(true); setProblem(''); setNews('')
    let done = false
    try {
      const r: Result = await rpc(fn, args)
      done = r.ok
      if (!r.ok) setProblem(say(r.reason))
      else if (args.p_weeks && Number(args.p_weeks) > 1) setNews(r.taken === args.p_weeks ? `Yours for the next ${r.taken} weeks.` : `Yours for ${r.taken} of ${args.p_weeks} weeks. Somebody already has the others.`)
    } catch { setProblem(say()) }
    await refresh().catch(() => setProblem(say()))
    setBusy(false)
    return done
  }

  async function ask(g: Board['open'][number]) {
    setBusy(true); setProblem(''); setNews('')
    try {
      const r: Result = await rpc('ask_family', { p_home: b.home.id, p_from: g.from, p_to: g.to })
      if (r.ok) setAsking({ text: askText(g, b), code: r.code })
      else { setProblem(say(r.reason)); await refresh() }
    } catch { setProblem(say()) }
    setBusy(false)
  }

  return (
    <div className="screen" aria-busy={busy}>
      <div className="col">
        {asked && <Asked key={asked} code={asked} b={b} rpc={rpc} refresh={refresh} choose={setTaking} close={() => askedDone?.()} />}
        <Open b={b} name={name} onTake={setTaking} onAsk={b.members.length > 1 ? ask : undefined} busy={busy} />
        <Now b={b} name={name} act={act} busy={busy} />
        {problem && <p className="problem" role="alert">{problem}</p>}
        {news && <p className="problem" role="status">{news}</p>}
      </div>
      <div className="col">
        <Week b={b} name={name} onTake={setTaking} />
        <Mine b={b} act={act} busy={busy} />
        <Record b={b} name={name} rows={compact ? 5 : 10} />
      </div>
      {asking && <Ask first={asking.text} close={() => setAsking(null)}
        send={async (text) => { const said = await send(text, asking.code); if (said) { setNews(said); setAsking(null) } }} />}
      {taking && <Take b={b} gap={taking} busy={busy} close={() => setTaking(null)}
        take={async (from, to, weeks) => { await act('take_hours', { p_home: b.home.id, p_from: from, p_to: to, p_weeks: weeks }); setTaking(null) }} />}
    </div>
  )
}

type Name = (id: string | null) => string
type Act = (fn: string, args: Record<string, unknown>) => Promise<boolean>

function Open({ b, name, onTake, onAsk, busy }: { b: Board; name: Name; onTake: (s: Span) => void; onAsk?: (g: Board['open'][number]) => void; busy: boolean }) {
  if (!b.open.length) return (
    <section className="open none">
      <h2><span className="big">0 h</span> open in the next 7 days</h2>
      <p>{b.needed_minutes ? `Every hour ${b.home.person} needs somebody has a name on it.` : `No hours are marked as needed yet.`}</p>
    </section>
  )
  const g = b.open[0], running = ms(g.from) <= ms(b.now)
  const who = g.falls_on ? name(g.falls_on) : null
  return (
    <section className="open">
      <h2><span className="big">{length(b.open_minutes)}</span> nobody has, in the next 7 days</h2>
      <div className="next">
        <p className="when">{gapText(g, b)}</p>
        <p>{!who ? `Nobody is planned before it.`
          : running ? `${cap(who)} ${who === 'you' ? 'are' : 'is'} in it now.`
          : `It falls on ${who} unless somebody takes it.`}</p>
        <div className="pair"><button className="light" onClick={() => onTake(g)}>Take these hours</button>
          {onAsk && <button className="onred" disabled={busy} onClick={() => onAsk(g)}>Ask the family</button>}</div>
      </div>
    </section>
  )
}
function Ask({ first, send, close }: { first: string; send: (text: string) => Promise<void>; close: () => void }) {
  const [text, setText] = useState(first), id = useId()
  return (
    <Sheet id={id} close={close}>
      <h3 id={id}>Ask the family</h3>
      <p>This goes out from your own phone, to the chat you pick. The app doesn't message anybody itself.</p>
      <label htmlFor={id + 't'}>Message</label>
      <textarea id={id + 't'} rows={4} maxLength={400} value={text} onChange={(e) => setText(e.target.value)} />
      <p>A link to these hours is added. Only people already in this home can open it, and it shows no names or details to anybody else.</p>
      <button className="main" onClick={() => send(text.trim())}>Send it</button>
      <button onClick={close}>Cancel</button>
    </Sheet>
  )
}

/** What somebody sees when they open the link from the message. */
function Asked({ code, b, rpc, refresh, choose, close }: { code: string; b: Board; rpc: Rpc; refresh: () => Promise<void>; choose: (s: Span) => void; close: () => void }) {
  const [a, setA] = useState<{ home: string; over: boolean; open: Span[] } | null | undefined>(undefined)
  const [mine, setMine] = useState(false), [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const load = () => rpc('open_ask', { p_code: code }).then(setA, () => setProblem(say()))
  useEffect(() => { load() }, [b])
  const take = async (s: Span) => {
    setBusy(true); setProblem('')
    try { const r: Result = await rpc('take_hours', { p_home: b.home.id, p_from: s.from, p_to: s.to }); r.ok ? setMine(true) : setProblem(say(r.reason)) }
    catch { setProblem(say()) }
    await refresh().catch(() => {}); await load(); setBusy(false)
  }
  if (a === undefined && !problem) return null
  const ok = a && a.home === b.home.id
  return (
    <section className="asked">
      <h3>{mine ? 'Thank you. These hours are yours.' : !ok ? "This link doesn't open anything here" : a.over ? 'These hours have passed'
        : a.open.length ? 'Can you take these hours?' : 'Somebody has already taken these hours'}</h3>
      {a === null && <p>It may be mistyped, or it belongs to a home this account isn't in.</p>}
      {ok && a.open.map((s) => <div key={s.from}><p>{gapText(s, b)}{mine && ' is still open'}</p>
        {ms(s.to) - ms(s.from) <= 24 * HOUR ? <button className="main" disabled={busy} onClick={() => take(s)}>I'll take it</button>
          : <button className="main" onClick={() => choose(s)}>Choose which hours</button>}</div>)}
      {problem && <p role="alert">{problem}</p>}
      <button className="link" onClick={close}>{mine || !ok || !a.open.length ? 'Close' : 'Not this time'}</button>
    </section>
  )
}

/** A gap that runs off the end of the week has no real end yet, so none is shown. */
function gapText(g: Span, b: Board) {
  const running = ms(g.from) <= ms(b.now), endless = ms(g.to) >= ms(b.to) && ms(g.to) - ms(g.from) > 24 * HOUR
  if (endless) return running ? 'From now on' : `${dayName(g.from, b)} ${clock(g.from, b.home.tz)} onward`
  return running ? `Now, until ${dayName(g.to, b) === 'Today' ? '' : dayName(g.to, b) + ' '}${clock(g.to, b.home.tz)}` : spanText(g, b)
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

function Now({ b, name, act, busy }: { b: Board; name: Name; act: Act; busy: boolean }) {
  const others = b.members.filter((m) => m.id !== b.me)
  const [to, setTo] = useState<string>('')
  const [note, setNote] = useState('')
  const [writing, setWriting] = useState(false)
  const [sure, setSure] = useState(false)
  const target = to || b.expected || ''
  const tz = b.home.tz, me = b.holder === b.me, p = b.home.person, o = b.offer
  const field = useId()
  useEffect(() => { setSure(false); setWriting(false); setTo(''); setNote('') }, [b.holder])

  const title = b.holder ? `${cap(name(b.holder))} ${me ? 'have' : 'has'} ${p}`
    : b.state === 'unconfirmed' ? `Nobody has confirmed` : `${p} doesn't need anybody now`
  const line =
    b.state === 'held_over' ? (b.expected
        ? `${b.custody.some((c) => c.member === b.expected && ms(c.from) >= ms(b.expected_from!)) ? `The plan has ${name(b.expected)} here since` : `${cap(name(b.expected))} ${b.expected === b.me ? 'were' : 'was'} due at`} ${clock(b.expected_from!, tz)}. ${me ? 'You are' : `${name(b.holder)} is`} still on until ${b.expected === b.me ? 'you say you have' : 'somebody says they have'} ${p}.`
        : `The plan has nobody here. ${me ? 'You are' : `${name(b.holder)} is`} on until somebody takes over.`)
    : b.state === 'on_plan' ? `Since ${clock(b.holder_since, tz)}. ${me ? 'Your' : 'Their'} plan runs until ${clock(until(b), tz)}, and then until somebody takes over.`
    : b.state === 'free_to_go' ? `Nobody is needed at this hour.`
    : b.state === 'unconfirmed' ? `Somebody should be with ${p} now, and nobody has said they are. That is not the same as knowing nobody is there. Call and ask.`
    : `The next hours start later.`
  const waited = o ? Math.floor((ms(b.now) - ms(o.offered_at)) / 60000) : 0

  return (
    <section className={`now ${b.state}`}>
      <h3 aria-live="polite">{title}</h3>
      {b.state === 'held_over' && b.held_over_since && ms(b.now) - ms(b.held_over_since) >= 60000 &&
        <p className="over">{between(b.held_over_since, b.now)} past the plan</p>}
      <p>{line}</p>

      {o && me && <div className="offer">
        <p><b>Waiting for {o.to ? name(o.to) : 'whoever comes first'}.</b> You still have {p} until they accept.
          {waited >= 10 && ` No answer for ${length(waited)}. A phone call may be quicker.`}</p>
        <button disabled={busy} onClick={() => act('answer_handoff', { p_handoff: o.id, p_answer: 'withdraw' })}>Take the offer back</button>
      </div>}

      {o && !me && (o.to === null || o.to === b.me) && <div className="offer">
        <p><b>{name(o.from)} is handing {p} to {o.to ? 'you' : 'whoever comes first'}.</b></p>
        {o.note && <blockquote>{o.note}</blockquote>}
        <button className="main" disabled={busy} onClick={() => act('answer_handoff', { p_handoff: o.id, p_answer: 'accept' })}>I've got {p}</button>
        {o.to && <button disabled={busy} onClick={() => act('answer_handoff', { p_handoff: o.id, p_answer: 'decline' })}>I can't take over</button>}
      </div>}

      {o && !me && o.to !== null && o.to !== b.me && <p className="offer">Offered to {name(o.to)} at {clock(o.offered_at, tz)}. No answer yet.</p>}

      {!o && b.declined && <p className="offer"><b>{cap(name(b.declined.by))} can't take over</b> ({clock(b.declined.at, tz)}). {me ? 'You still have' : `${name(b.holder)} still has`} {p}.</p>}

      {!o && me && others.length > 0 && (writing ? (
        <form className="offer" onSubmit={async (e) => { e.preventDefault()
          if (await act('offer_handoff', { p_home: b.home.id, p_to: target || null, p_note: note })) { setWriting(false); setNote('') } }}>
          <label htmlFor={field + 't'}>Hand over to</label>
          <select id={field + 't'} value={target} onChange={(e) => setTo(e.target.value)}>
            {others.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            <option value="">Whoever comes first</option>
          </select>
          <label htmlFor={field + 'n'}>What they should know (optional)</label>
          <textarea id={field + 'n'} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ate lunch at one. Glasses are by the sink." />
          <button className="main" disabled={busy}>Offer the handover</button>
          <button type="button" onClick={() => setWriting(false)}>Cancel</button>
        </form>
      ) : <button className="main" onClick={() => setWriting(true)}>Hand over{b.expected ? ` to ${name(b.expected)}` : ''}</button>)}
      {me && others.length === 0 && <p className="offer">Invite somebody below, so there is a person to hand over to.</p>}
      {me && b.state === 'free_to_go' && <button disabled={busy} onClick={() => act('stand_down', { p_home: b.home.id })}>Finish without a handover</button>}
      {b.holder && !me && !(o && (o.to === null || o.to === b.me)) && (sure ? <div className="offer">
        <p>Only if you are with {p} now and can't get {name(b.holder)} to hand over. The record will show there was no handover.</p>
        <button disabled={busy} onClick={() => act('start_watch', { p_home: b.home.id, p_instead: true })}>I'm with {p}. Put me on</button>
        <button onClick={() => setSure(false)}>Cancel</button></div>
        : <button className="link" onClick={() => setSure(true)}>{name(b.holder)} can't answer?</button>)}
      {!b.holder && <button className="main" disabled={busy} onClick={() => act('start_watch', { p_home: b.home.id })}>I'm with {p}</button>}
    </section>
  )
}

/** End of the holder's planned hours, following shifts that touch. */
function until(b: Board) {
  let end = ms(b.now)
  for (const s of b.shifts) if (s.member === b.holder && ms(s.from) <= end && ms(s.to) > end) end = ms(s.to)
  return end
}

function Week({ b, name, onTake }: { b: Board; name: Name; onTake: (s: Span) => void }) {
  const now = ms(b.now)
  const rows = useMemo(() => days(b).map(([a, z]) => {
    const cut = <T extends Span>(list: T[]) => list.filter((s) => ms(s.to) > a && ms(s.from) < z)
      .map((s) => { const x = Math.max(ms(s.from), a), y = Math.min(ms(s.to), z)
        return { s, left: ((x - a) / (z - a)) * 100, width: ((y - x) / (z - a)) * 100, min: (y - x) / 60000 } })
    return { a, z, needed: cut(b.needed.map(([from, to]) => ({ from, to }))), shifts: cut(b.shifts), open: cut(b.open) }
  }), [b])
  return (
    <section className="week">
      <h3>The next 7 days</h3>
      <ol>
        {rows.map((r) => {
          const total = r.open.reduce((n, o) => n + o.min, 0)
          return (
            <li key={r.a}>
              <span className="day"><b>{dayName(r.a, b).slice(0, 3) === 'Tod' ? 'Today' : dayName(r.a, b) === 'Tomorrow' ? 'Tmrw' : dayName(r.a, b).slice(0, 3)}</b>
                <span className={total ? 'sum has' : 'sum'}>{total ? length(total).replace(' min', total < 60 ? ' min' : '') : 'full'}</span></span>
              <div className="track">
                {r.needed.map((x, i) => <i key={'n' + i} className="need" style={{ left: x.left + '%', width: x.width + '%' }} />)}
                {r.shifts.map((x) => <span key={x.s.id} className={`turn${x.s.member === b.me ? ' me' : ''}${ms(x.s.to) <= now ? ' past' : ''}`}
                  style={{ left: x.left + '%', width: x.width + '%' }} title={`${cap(name(x.s.member))}, ${spanText(x.s, b)}`}>
                  {x.width * 2.3 >= cap(name(x.s.member)).length * 7 + 3 ? cap(name(x.s.member)) : ''}</span>)}
                {r.open.map((x, i) => <button key={'o' + i} className="gap" style={{ left: x.left + '%', width: x.width + '%' }}
                  onClick={() => onTake(x.s)} aria-label={`Nobody: ${spanText(x.s, b)}. Take these hours`} />)}
                {now >= r.a && now < r.z && <b className="tick" style={{ left: ((now - r.a) / (r.z - r.a)) * 100 + '%' }} />}
              </div>
            </li>
          )
        })}
      </ol>
      <p className="key"><i className="k-gap" /> nobody <i className="k-me" /> you <i className="k-turn" /> somebody else <i className="k-tick" /> now</p>
    </section>
  )
}

function Mine({ b, act, busy }: { b: Board; act: Act; busy: boolean }) {
  const mine = b.shifts.filter((s) => s.member === b.me && ms(s.to) > ms(b.now))
  if (!mine.length) return null
  return (
    <section className="mine">
      <h3>Your hours</h3>
      <ul>{mine.map((s) => <li key={s.id}><span>{spanText(s, b)}</span>
        <button className="link" disabled={busy} onClick={() => act('give_back', { p_shift: s.id })} aria-label={`Give back ${spanText(s, b)}`}>Give back</button></li>)}</ul>
    </section>
  )
}

function Record({ b, name, rows }: { b: Board; name: Name; rows: number }) {
  const extra = new Map<string, number>()
  for (const c of b.custody) if (c.member) extra.set(c.member, (extra.get(c.member) ?? 0) + c.beyond_plan)
  const list = [...extra].filter(([, n]) => n > 0).sort((a, z) => z[1] - a[1])
  return (
    <section className="record">
      <h3>Who really had {b.home.person}</h3>
      {list.length > 0 && <p className="extra">Past the plan, last 7 days: {list.map(([m, n], i) => <span key={m}>{i > 0 && ', '}<b>{cap(name(m))}</b> {length(n)}</span>)}</p>}
      <ol>{b.custody.slice(0, rows).map((c) => (
        <li key={c.from}><span>{c.member ? cap(name(c.member)) : 'Nobody confirmed'}{c.unoffered && <small> without a handover</small>}</span>
          <span>{shortDay(c.from, b)} {clock(c.from, b.home.tz)} to {c.to ? clock(c.to, b.home.tz) : 'now'}</span>
          <span className="plus">{c.beyond_plan > 0 ? `+${length(c.beyond_plan)}` : ''}</span></li>))}</ol>
    </section>
  )
}
const shortDay = (t: string, b: Board) => { const d = dayName(t, b); return d === 'Today' ? 'Today' : d.slice(0, 3) }

function Take({ b, gap, busy, close, take }: { b: Board; gap: Span; busy: boolean; close: () => void; take: (from: string, to: string, weeks: number) => void }) {
  const a = Math.max(ms(gap.from), Math.floor(ms(b.now) / 60000) * 60000), z = ms(gap.to), id = useId()
  const [from, setFrom] = useState(a)
  const [weeks, setWeeks] = useState(1)
  const whole = (z - a) <= 12 * HOUR
  const [len, setLen] = useState(whole ? z - a : 8 * HOUR)
  const starts = [a]; for (let t = Math.ceil((a + 1) / HALF) * HALF; t < z; t += HALF) starts.push(t)
  const max = Math.min(z - from, 24 * HOUR)
  const lens = new Set<number>(); for (let l = HALF; l <= max; l += HALF) lens.add(l)
  if (z - from <= 24 * HOUR) lens.add(z - from)
  const use = Math.min(len, max)
  if (!lens.has(use)) lens.add(use)
  const iso = (t: number) => new Date(t).toISOString()
  return (
    <Sheet id={id} close={close}>
        <h3 id={id}>Take hours for yourself</h3>
        <p>Open: {gapText(gap, b)}. You can take part of it.</p>
        <label htmlFor={id + 'f'}>From</label>
        <select id={id + 'f'} value={from} onChange={(e) => setFrom(+e.target.value)}>
          {starts.map((t) => <option key={t} value={t}>{dayName(t, b)} {clock(t, b.home.tz)}</option>)}</select>
        <label htmlFor={id + 'l'}>Until</label>
        <select id={id + 'l'} value={use} onChange={(e) => setLen(+e.target.value)}>
          {[...lens].sort((x, y) => x - y).map((l) => <option key={l} value={l}>{clock(from + l, b.home.tz)} ({length(l / 60000)})</option>)}</select>
        <label htmlFor={id + 'w'}>Repeat</label>
        <select id={id + 'w'} value={weeks} onChange={(e) => setWeeks(+e.target.value)}>
          <option value={1}>Just this once</option><option value={4}>Every week, 4 times</option><option value={8}>Every week, 8 times</option></select>
        <button className="main" disabled={busy} onClick={() => take(iso(from), iso(from + use), weeks)}>Take {length(use / 60000)}</button>
        <button onClick={close}>Cancel</button>
    </Sheet>
  )
}

function Sheet({ id, close, children }: { id: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { const back = document.activeElement as HTMLElement | null; box.current?.focus({ preventScroll: true }); return () => back?.focus?.({ preventScroll: true }) }, [])
  return <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} ref={box} onKeyDown={(e) => e.key === 'Escape' && close()}>
    <div className="paper">{children}</div></div>
}
