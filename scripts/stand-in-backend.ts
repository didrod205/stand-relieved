// A stand-in for the Amplify backend, for clicking through /app on a computer without Docker.
// It is NOT Amplify: it answers the few /auth and /rest/rpc calls this app makes, from PGlite,
// with fake sessions and plain passwords in memory. `aws amplifygen3 local run` is the real thing.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { engine } from '../tests/setup'

const e = await engine()
const users = new Map<string, any>(), sessions = new Map<string, any>()
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (u: any) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: u.id, role: 'authenticated', iat: Date.now() / 1000 | 0, exp: (Date.now() / 1000 | 0) + 900 })}.x`

createServer(async (q, s) => {
  let raw = ''; for await (const c of q) raw += c
  const url = new URL(q.url!, 'http://x'), body = raw ? JSON.parse(raw) : {}
  s.setHeader('access-control-allow-origin', q.headers.origin ?? '*'); s.setHeader('access-control-allow-credentials', 'true')
  s.setHeader('access-control-allow-headers', q.headers['access-control-request-headers'] ?? '*'); s.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS')
  const send = (code: number, o: unknown) => { s.statusCode = code; s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)) }
  if (q.method === 'OPTIONS') return send(200, {})
  const sid = /sid=([\w-]+)/.exec(q.headers.cookie ?? '')?.[1], user = sid && sessions.get(sid)
  const session = (u: any, token: string) => ({ session: { id: token, token, userId: u.id, expiresAt: new Date(Date.now() + 6048e5), createdAt: new Date(), updatedAt: new Date() }, user: u })
  const open = (u: any) => { const t = randomUUID(); sessions.set(t, u); s.setHeader('set-cookie', `sid=${t}; Path=/; HttpOnly; SameSite=Lax`); return send(200, { token: t, user: u, redirect: false }) }
  const p = url.pathname
  try {
    if (p === '/auth/sign-up/email') {
      if (users.has(body.email)) return send(422, { code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', message: 'exists' })
      const u = { id: randomUUID(), email: body.email, name: body.name, emailVerified: false, createdAt: new Date(), updatedAt: new Date() }
      users.set(body.email, { u, pw: body.password }); await e.addUser(u.id); return open(u)
    }
    if (p === '/auth/sign-in/email') {
      const x = users.get(body.email)
      return x?.pw === body.password ? open(x.u) : send(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'no' })
    }
    if (p === '/auth/get-session') return send(200, user ? session(user, sid!) : null)
    if (p === '/auth/token') return user ? send(200, { token: jwt(user) }) : send(401, { code: 'UNAUTHORIZED' })
    if (p === '/auth/sign-out') { sessions.delete(sid!); return send(200, { success: true }) }
    const bearer = /^Bearer [^.]+\.([^.]+)\./.exec(q.headers.authorization ?? '')?.[1]
    const uid = bearer ? JSON.parse(Buffer.from(bearer, 'base64url').toString()).sub : null
    if (p === '/rest/homes') return send(200, (await e.as(uid, (tx) => tx.query('select id, person from public.homes order by created_at'))).rows)
    if (p.startsWith('/rest/rpc/')) return send(200, await e.rpc(uid, p.slice(10), body))
    send(404, { message: 'not in the stand-in: ' + p })
  } catch (x: any) { send(x.code === '42501' ? 403 : 400, { code: x.code, message: x.message }) }
}).listen(4290, '127.0.0.1', () => console.log('stand-in on http://127.0.0.1:4290'))
