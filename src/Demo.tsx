import { useCallback, useEffect, useState } from 'react'
import { Screen } from './Screen'
import { clock, type Board } from './api'
import type { Attack, Demo } from './local/demo'

const PEOPLE = ['maya', 'ben', 'ruth'] as const
type Who = (typeof PEOPLE)[number]
const label = (w: Who) => w[0].toUpperCase() + w.slice(1)

export function DemoPage() {
  const [demo, setDemo] = useState<Demo | null>(null)
  const [boards, setBoards] = useState<Partial<Record<Who, Board>>>({})
  const [failed, setFailed] = useState('')
  const [run, setRun] = useState(0)
  const [right, setRight] = useState<Who>('ben')
  const [front, setFront] = useState<Who>('maya')

  useEffect(() => {
    let live = true
    setDemo(null); setBoards({})
    import('./local/demo').then((m) => m.startDemo()).then((d) => live && setDemo(d))
      .catch((x) => live && setFailed(String(x?.message ?? x)))
    return () => { live = false }
  }, [run])

  const refresh = useCallback(async () => {
    if (!demo) return
    const next: Partial<Record<Who, Board>> = {}
    for (const w of PEOPLE) next[w] = await demo.rpc(w)('board', { p_home: demo.home })
    setBoards(next)
  }, [demo])
  useEffect(() => { refresh(); const t = setInterval(refresh, 20_000); return () => clearInterval(t) }, [refresh])

  const b = boards.maya
  const nameOf = (id: string | null) => b?.members.find((m) => m.id === id)?.name ?? 'Nobody'
  const accepted = Boolean(b && b.holder === b.members.find((m) => m.name === 'Ben')?.id)
  const step = !b ? 0 : accepted ? 3 : b.offer ? 2 : 1
  const shown: Who[] = ['maya', right]

  return (
    <main className="home">
      <div className="hero">
        <div className="copy">
          <p className="brand"><Mark /> Stand Relieved</p>
          <h1>An open shift is never empty. Somebody is stuck in it.</h1>
          <p className="lead">A rota for families who look after a person who can't be left alone. It leads with the hours nobody has, says whose evening they will take, and ends a turn only when the next person says "I've got him."</p>
          <ol className="steps">
            <li className={step === 1 ? 'on' : step > 1 ? 'done' : ''}><b>On Maya's phone, hand over to Ben.</b> Nothing moves yet. She still has Leo.</li>
            <li className={step === 2 ? 'on' : step > 2 ? 'done' : ''}><b>On Ben's phone, tap "I've got Leo".</b> Her turn ends in the same instant his begins.</li>
            <li className={step === 3 ? 'on' : ''}><b>Look at tonight.</b> Nobody has it, so it falls on Ben. Take it from either phone.</li>
          </ol>
          <p className="links"><a className="button" href="/app">Set up your own home</a>
            {demo && demo.hoursLeft() > 0 && <button onClick={async () => { await demo.passOneHour(); await refresh() }}>Let an hour pass</button>}
            {demo && <button onClick={() => setRun(run + 1)}>Start over</button>}</p>
          <p className="fine">Leo, Maya, Ben and Ruth are made up. This sample home is a real Postgres database running in your browser tab, and nothing you do here is sent anywhere. Not for emergencies, and not a medical device.</p>
        </div>

        <div className="stage">
          <div className="tabs" role="group" aria-label="Whose phone">
            {shown.map((w) => <button key={w} aria-pressed={front === w} onClick={() => setFront(w)}>{label(w)}'s phone
              <span>{b ? (nameOf(b.holder) === label(w) ? 'has Leo' : b.offer?.to === boards[w]?.me ? 'being asked' : 'off duty') : ' '}</span></button>)}
          </div>
          <div className="phones">
            {shown.map((w, i) => (
              <div key={w} className={`phone${front === w ? ' front' : ''}`}>
                <div className="bar"><b>{i === 0 ? "Maya's phone" : <select aria-label="Second phone belongs to" value={right} onChange={(e) => { setRight(e.target.value as Who); setFront(e.target.value as Who) }}>
                  <option value="ben">Ben's phone</option><option value="ruth">Ruth's phone</option></select>}</b>
                  <span>{boards[w] ? clock(boards[w]!.now, boards[w]!.home.tz) : ''}</span></div>
                {boards[w] && demo ? <Screen b={boards[w]!} rpc={demo.rpc(w)} refresh={refresh} compact />
                  : <div className="loading">{failed ? <p>The sample home could not start in this browser. {failed}</p>
                    : <p>Starting Postgres in this tab. The first visit downloads about 14 MB before compression.</p>}</div>}
              </div>
            ))}
          </div>
        </div>
      </div>
      {demo && <Break attacks={demo.attacks} after={refresh} />}
      <About />
    </main>
  )
}

function Break({ attacks, after }: { attacks: Attack[]; after: () => void }) {
  const [on, setOn] = useState(attacks[0])
  const [out, setOut] = useState<Record<string, { refused: boolean; text: string }>>({})
  const res = out[on.id]
  return (
    <section className="break">
      <h2>Try to break it</h2>
      <p>These statements skip the app. The first five run as the owner of the database, whom row level security does not stop. They are sent to the Postgres in this tab, and the reply is whatever Postgres says.</p>
      <div className="lab">
        <ul>{attacks.map((a) => <li key={a.id}><button aria-pressed={a === on} onClick={() => setOn(a)}>{a.title}<span>{out[a.id] ? (out[a.id].refused ? 'refused' : 'went through') : ''}</span></button></li>)}</ul>
        <div className="sql">
          <pre>{on.sql}</pre>
          <button className="main" onClick={async () => { const r = await on.run(); setOut((o) => ({ ...o, [on.id]: r })); after() }}>Run this</button>
          <p className="reply" role="status">{res ? <><b>{res.refused ? 'Refused.' : 'Not refused.'}</b> <code>{res.text}</code></> : 'Not run yet.'}</p>
        </div>
      </div>
    </section>
  )
}

function About() {
  return (
    <section className="about">
      <div><h2>Why a turn can't just end</h2>
        <p>On paper, a shift ends when the clock says so. But a person who can't be left alone doesn't stop needing somebody at 3 o'clock. If the next person is late, the one who is there stays, and the plan never shows it. Here the time past the plan is written down with a name.</p>
        <p>Sailors learn the same rule as the fifth general order of a sentry: <a href="https://www.netc.navy.mil/Portals/46/NSTC/OTCN/docs/OCR%20Appendix%20B.pdf">"Quit my post only when properly relieved."</a></p></div>
      <div><h2>Three answers, not two</h2>
        <p>"Nobody is there" and "nobody has said" are different things, and mixing them up can leave somebody alone. An open shift, an unanswered handover and an unconfirmed hour each look different here, and none of them is shown as covered.</p></div>
      <div><h2>How it is made</h2>
        <p>Postgres multiranges subtract taken hours from needed hours. Who has Leo is a chain of rows in which each start is a foreign key to the end before it, so a hole can't be stored. Real homes run on the AWS Amplify backend, with the same migration files as the sample above.</p>
        <p>The idea, code, copy and video were made by Claude, an AI agent, working for the entrant Kyoungchan Yang.</p></div>
    </section>
  )
}

export const Mark = () => <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true"><rect width="8" height="10" fill="currentColor" /><rect x="9" width="8" height="10" fill="var(--open)" /><rect x="18" width="8" height="10" fill="currentColor" /></svg>
