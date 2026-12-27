// A real Postgres (PGlite, WebAssembly) running the same files as the deployed backend.
// Used by the tests in Node and by the demo home in the browser. The only thing added
// is a stand-in for what Amplify provides: the auth schema, auth.uid() and the two roles.
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'

const PLATFORM = `
  create role anon nologin; create role authenticated nologin;
  create schema extensions; create schema auth;
  create table auth."user" (id text primary key);
  create function auth.uid() returns text language sql stable
    as $$ select nullif(current_setting('request.uid', true), '') $$;
  grant usage on schema auth, public to anon, authenticated;
`

export async function createEngine(migrations: string[]) {
  const db = await PGlite.create({ extensions: { btree_gist } })
  await db.exec(PLATFORM)
  for (const sql of migrations) await db.transaction((tx) => tx.exec(sql).then(() => undefined))

  /** Run as a signed-in user, the way the data API does: RLS and grants apply. */
  const as = <T>(uid: string | null, fn: (tx: Transaction) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.query("select set_config('request.uid', $1, true)", [uid ?? ''])
      await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`)
      return fn(tx)
    }) as Promise<T>

  const rpc = async <T = any>(uid: string | null, name: string, args: Record<string, unknown> = {}): Promise<T> => {
    if (!/^[a-z_]+$/.test(name)) throw new Error('bad function name')
    const keys = Object.keys(args)
    const sql = `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`
    return as(uid, async (tx) => (await tx.query<{ r: T }>(sql, keys.map((k) => args[k]))).rows[0].r)
  }
  const addUser = (id: string) => db.query('insert into auth."user" (id) values ($1)', [id])
  return { db, as, rpc, addUser }
}
export type Engine = Awaited<ReturnType<typeof createEngine>>
