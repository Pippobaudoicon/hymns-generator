import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { sign, verify } from 'hono/jwt'
import { byNumber, candidates, categories, hymns, pickService, sample, tags, type Festivity } from './hymns'
import { hashPassword, verifyPassword } from './password'

type User = {
  id: number
  username: string
  email: string
  hashed_password: string
  full_name: string | null
  role: string
  is_active: number
  area_id: number | null
  stake_id: number | null
  created_at: string
}
type Ward = { id: number; name: string; stake_id: number | null; stake_name: string | null; created_at: string }
type Env = { Bindings: { DB: D1Database; JWT_SECRET: string }; Variables: { user: User } }
type Ctx = Context<Env>

const RANK: Record<string, number> = { ward_user: 1, stake_manager: 2, area_manager: 3, superadmin: 4 }

const app = new Hono<Env>()
const body = (c: Ctx) => c.req.json<any>()

const fail = (status: 400 | 401 | 403 | 404, message: string): never => {
  throw new HTTPException(status, { message })
}

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ detail: err.message }, err.status)
  if (err.message.includes('UNIQUE constraint failed')) return c.json({ detail: 'Nome, username o email già in uso' }, 400)
  if (err.message.includes('FOREIGN KEY constraint failed')) return c.json({ detail: 'Elemento collegato non trovato' }, 400)
  console.error(err)
  return c.json({ detail: 'Errore interno' }, 500)
})

app.get('/', (c) => c.redirect('/login'))

// --- Auth ---

const auth = (minRole = 'ward_user'): MiddlewareHandler<Env> => async (c, next) => {
  const token = c.req.header('Authorization')?.replace(/^Bearer /, '') ?? ''
  const payload = await verify(token, c.env.JWT_SECRET, 'HS256').catch(() => null)
  const user = payload && (await c.env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(payload.sub).first<User>())
  if (!user) return c.json({ detail: 'Not authenticated' }, 401)
  if (!user.is_active) fail(403, 'Utente disattivato')
  if (RANK[user.role] < RANK[minRole]) fail(403, 'Permessi insufficienti')
  c.set('user', user)
  await next()
}

/** SQL condition on `w` (wards) for the wards a user may see, with its parameters. */
function wardScope(u: User): [string, (number | null)[]] {
  if (u.role === 'superadmin') return ['1', []]
  if (u.role === 'area_manager' && u.area_id) return ['w.stake_id IN (SELECT id FROM stakes WHERE area_id = ?)', [u.area_id]]
  if (u.role === 'stake_manager' && u.stake_id) return ['w.stake_id = ?', [u.stake_id]]
  return ['w.id IN (SELECT ward_id FROM user_ward_assignments WHERE user_id = ?)', [u.id]]
}

async function visibleWards(c: Ctx): Promise<Ward[]> {
  const [scope, params] = wardScope(c.var.user)
  const { results } = await c.env.DB.prepare(
    `SELECT w.*, s.name AS stake_name FROM wards w LEFT JOIN stakes s ON s.id = w.stake_id WHERE ${scope} ORDER BY w.name`,
  )
    .bind(...params)
    .all<Ward>()
  return results
}

async function requireWard(c: Ctx, id: unknown): Promise<Ward> {
  return (await visibleWards(c)).find((w) => w.id === Number(id)) ?? fail(404, 'Rione non trovato o non accessibile')
}

/** Managers may only touch stakes in their own area, or their own stake. */
async function requireStake(c: Ctx, id: unknown) {
  const u = c.var.user
  const stake = await c.env.DB.prepare('SELECT * FROM stakes WHERE id = ?').bind(Number(id)).first<{ id: number; area_id: number | null }>()
  const ok =
    stake &&
    (u.role === 'superadmin' ||
      (u.role === 'area_manager' && stake.area_id === u.area_id) ||
      (u.role === 'stake_manager' && stake.id === u.stake_id))
  if (!ok) fail(404, 'Palo non trovato o non accessibile')
}

const requireName = (name: unknown) => (typeof name === 'string' && name.trim() ? name.trim() : fail(400, 'Il nome è obbligatorio'))

const userJson = ({ hashed_password, ...u }: User & { ward_ids: string }) => {
  const { ward_ids, ...rest } = u
  return { ...rest, is_active: !!u.is_active, assigned_ward_ids: JSON.parse(ward_ids) as number[] }
}

async function visibleUsers(c: Ctx) {
  const u = c.var.user
  const [scope, params] = wardScope(u)
  const { results } = await c.env.DB.prepare(
    `SELECT u.*, (SELECT json_group_array(ward_id) FROM user_ward_assignments WHERE user_id = u.id) AS ward_ids
     FROM users u
     WHERE ? = 'superadmin' OR u.id = ?
       OR u.id IN (SELECT a.user_id FROM user_ward_assignments a JOIN wards w ON w.id = a.ward_id WHERE ${scope})
       OR (? = 'area_manager' AND u.stake_id IN (SELECT id FROM stakes WHERE area_id = ?))
     ORDER BY u.id`,
  )
    .bind(u.role, u.id, ...params, u.role, u.area_id)
    .all<User & { ward_ids: string }>()
  return results
}

/** A user the caller may edit: visible, and of a lower role unless the caller is superadmin. */
async function requireEditableUser(c: Ctx) {
  const target = (await visibleUsers(c)).find((x) => x.id === Number(c.req.param('id'))) ?? fail(404, 'Utente non trovato')
  const me = c.var.user
  if (me.role !== 'superadmin' && RANK[target.role] >= RANK[me.role]) fail(403, 'Permessi insufficienti')
  return target
}

const checkPassword = (p: unknown) =>
  typeof p === 'string' && p.length >= 8 ? p : fail(400, 'La password deve avere almeno 8 caratteri')

function checkRole(c: Ctx, role: string) {
  if (!(role in RANK)) fail(400, 'Ruolo non valido')
  const me = c.var.user
  if (me.role !== 'superadmin' && RANK[role] >= RANK[me.role]) fail(403, 'Non puoi assegnare questo ruolo')
}

app.post('/auth/login', async (c) => {
  const form = await c.req.parseBody()
  const user = await c.env.DB.prepare('SELECT * FROM users WHERE username = ?')
    .bind(String(form.username ?? '').toLowerCase())
    .first<User>()
  if (!user || !(await verifyPassword(String(form.password ?? ''), user.hashed_password))) return fail(401, 'Username o password errati')
  if (!user.is_active) fail(403, 'Utente disattivato')
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600
  return c.json({ access_token: await sign({ sub: user.username, exp }, c.env.JWT_SECRET, 'HS256'), token_type: 'bearer' })
})

app.get('/auth/me', auth(), async (c) => c.json(userJson((await visibleUsers(c)).find((u) => u.id === c.var.user.id)!)))

app.get('/auth/users', auth('stake_manager'), async (c) => c.json((await visibleUsers(c)).map(userJson)))

app.post('/auth/users', auth('stake_manager'), async (c) => {
  const b = await body(c)
  const username = requireName(b.username).toLowerCase()
  const role = b.role ?? 'ward_user'
  checkRole(c, role)
  const hash = await hashPassword(checkPassword(b.password))
  await c.env.DB.prepare('INSERT INTO users (username, email, hashed_password, full_name, role) VALUES (?, ?, ?, ?, ?)')
    .bind(username, requireName(b.email), hash, b.full_name ?? null, role)
    .run()
  return c.json({ message: 'Utente creato' })
})

app.put('/auth/users/:id{[0-9]+}', auth('stake_manager'), async (c) => {
  const user = await requireEditableUser(c)
  const b = await body(c)
  if (b.role && b.role !== user.role) checkRole(c, b.role)
  const hash = b.password ? await hashPassword(checkPassword(b.password)) : user.hashed_password
  await c.env.DB.prepare('UPDATE users SET email = ?, full_name = ?, role = ?, is_active = ?, hashed_password = ? WHERE id = ?')
    .bind(b.email || user.email, b.full_name ?? user.full_name, b.role || user.role, Number(b.is_active ?? user.is_active), hash, user.id)
    .run()
  return c.json({ message: 'Utente aggiornato' })
})

app.delete('/auth/users/:id{[0-9]+}', auth('superadmin'), async (c) => {
  const user = await requireEditableUser(c)
  if (user.id === c.var.user.id) fail(400, 'Non puoi eliminare te stesso')
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run()
  return c.json({ message: 'Utente eliminato' })
})

app.put('/auth/users/:id{[0-9]+}/wards', auth('stake_manager'), async (c) => {
  const user = await requireEditableUser(c)
  const allowed = new Set((await visibleWards(c)).map((w) => w.id))
  // The "select all" checkboxes of the admin form arrive as null.
  const ids = [...new Set<number>((await body(c)).ward_ids.filter((id: unknown) => id !== null))]
  if (!ids.every((id) => allowed.has(id))) fail(400, 'Alcuni rioni non sono validi')
  const db = c.env.DB
  await db.batch([
    db.prepare('DELETE FROM user_ward_assignments WHERE user_id = ?').bind(user.id),
    ...ids.map((id) => db.prepare('INSERT INTO user_ward_assignments (user_id, ward_id) VALUES (?, ?)').bind(user.id, id)),
  ])
  return c.json({ message: 'Rioni aggiornati' })
})

// --- Areas, stakes, wards ---

const STAKES = `SELECT s.*, a.name AS area_name, (SELECT count(*) FROM wards WHERE stake_id = s.id) AS ward_count
  FROM stakes s LEFT JOIN areas a ON a.id = s.area_id`

app.get('/areas', auth(), async (c) =>
  c.json(
    (await c.env.DB.prepare('SELECT a.*, (SELECT count(*) FROM stakes WHERE area_id = a.id) AS stake_count FROM areas a ORDER BY name').all())
      .results,
  ),
)
app.post('/areas', auth('superadmin'), async (c) => {
  await c.env.DB.prepare('INSERT INTO areas (name) VALUES (?)').bind(requireName((await body(c)).name)).run()
  return c.json({ message: 'Area creata' })
})
app.put('/areas/:id{[0-9]+}', auth('superadmin'), async (c) => {
  await c.env.DB.prepare('UPDATE areas SET name = ? WHERE id = ?').bind(requireName((await body(c)).name), c.req.param('id')).run()
  return c.json({ message: 'Area aggiornata' })
})
app.delete('/areas/:id{[0-9]+}', auth('superadmin'), async (c) => {
  await c.env.DB.prepare('DELETE FROM areas WHERE id = ?').bind(c.req.param('id')).run()
  return c.json({ message: 'Area eliminata' })
})
app.get('/areas/:id{[0-9]+}/stakes', auth(), async (c) =>
  c.json((await c.env.DB.prepare(`${STAKES} WHERE s.area_id = ? ORDER BY s.name`).bind(c.req.param('id')).all()).results),
)

app.get('/stakes', auth(), async (c) => {
  const { role, area_id } = c.var.user
  const own = role === 'area_manager' ? area_id : null
  return c.json((await c.env.DB.prepare(`${STAKES} WHERE ?1 IS NULL OR s.area_id = ?1 ORDER BY s.name`).bind(own).all()).results)
})
app.post('/stakes', auth('area_manager'), async (c) => {
  const b = await body(c)
  const u = c.var.user
  const areaId = u.role === 'area_manager' ? u.area_id : b.area_id || null
  await c.env.DB.prepare('INSERT INTO stakes (name, area_id) VALUES (?, ?)').bind(requireName(b.name), areaId).run()
  return c.json({ message: 'Palo creato' })
})
app.put('/stakes/:id{[0-9]+}', auth('area_manager'), async (c) => {
  await requireStake(c, c.req.param('id'))
  const b = await body(c)
  const u = c.var.user
  const areaId = u.role === 'area_manager' ? u.area_id : b.area_id || null
  await c.env.DB.prepare('UPDATE stakes SET name = ?, area_id = ? WHERE id = ?').bind(requireName(b.name), areaId, c.req.param('id')).run()
  return c.json({ message: 'Palo aggiornato' })
})
app.delete('/stakes/:id{[0-9]+}', auth('area_manager'), async (c) => {
  await requireStake(c, c.req.param('id'))
  await c.env.DB.prepare('DELETE FROM stakes WHERE id = ?').bind(c.req.param('id')).run()
  return c.json({ message: 'Palo eliminato' })
})
app.get('/stakes/:id{[0-9]+}/wards', auth(), async (c) =>
  c.json((await visibleWards(c)).filter((w) => w.stake_id === Number(c.req.param('id')))),
)

const listWards = async (c: Ctx) => c.json(await visibleWards(c))
app.get('/wards', auth(), listWards)
app.get('/api/v1/wards', auth(), listWards)
app.post('/wards', auth('stake_manager'), async (c) => {
  const b = await body(c)
  await requireStake(c, b.stake_id)
  await c.env.DB.prepare('INSERT INTO wards (name, stake_id) VALUES (?, ?)').bind(requireName(b.name), b.stake_id).run()
  return c.json({ message: 'Rione creato' })
})
app.put('/wards/:id{[0-9]+}', auth('stake_manager'), async (c) => {
  const ward = await requireWard(c, c.req.param('id'))
  const b = await body(c)
  await requireStake(c, b.stake_id)
  await c.env.DB.prepare('UPDATE wards SET name = ?, stake_id = ? WHERE id = ?').bind(requireName(b.name), b.stake_id, ward.id).run()
  return c.json({ message: 'Rione aggiornato' })
})
app.delete('/wards/:id{[0-9]+}', auth('stake_manager'), async (c) => {
  const ward = await requireWard(c, c.req.param('id'))
  await c.env.DB.prepare('DELETE FROM wards WHERE id = ?').bind(ward.id).run()
  return c.json({ message: 'Rione eliminato' })
})

// --- Hymns ---

const romeToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' })

function nextSunday() {
  const d = new Date(romeToday())
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7))
  return d.toISOString().slice(0, 10)
}

function parseFestivity(on: unknown, kind: unknown): Festivity | null {
  if (on !== true && on !== 'true') return null
  return kind === 'natale' || kind === 'pasqua' ? kind : fail(400, 'Scegli il tipo di festività')
}

/** Hymn number -> weeks since the ward last used it, for the last 5 weeks. */
async function recentHymns(c: Ctx, wardId: number) {
  const { results } = await c.env.DB.prepare(
    `SELECT h.hymn_number AS n, (julianday(?1) - julianday(max(s.selection_date))) / 7 AS weeks
     FROM hymn_selections s JOIN selected_hymns h ON h.selection_id = s.id
     WHERE s.ward_id = ?2 AND s.selection_date > date(?1, '-35 days') GROUP BY h.hymn_number`,
  )
    .bind(romeToday(), wardId)
    .all<{ n: number; weeks: number }>()
  return new Map(results.map((r) => [r.n, r.weeks]))
}

app.get('/api/v1/stats', (c) =>
  c.json({ total_hymns: hymns.length, categories: categories.length, tags: tags.length, sacramento_hymns: candidates(2, null).length }),
)
app.get('/api/v1/categories', (c) => c.json(categories))
app.get('/api/v1/tags', (c) => c.json(tags))
app.get('/api/v1/get_hymn', (c) => c.json(byNumber.get(Number(c.req.query('number'))) ?? null))

app.get('/api/v1/all', auth(), (c) => {
  const q = c.req.query()
  const [search, category, tag] = [q.search, q.category, q.tag].map((s) => s?.toLowerCase())
  const has = (list: string[]) => list.some((s) => s.toLowerCase().includes(search!))
  const found = hymns.filter(
    (h) =>
      (!category || h.bookSectionTitle === category) &&
      (!tag || h.tags.some((t) => t.toLowerCase() === tag)) &&
      (!search || has([String(h.songNumber), h.title, ...h.composers, ...h.authors])),
  )
  const page = Math.max(1, Number(q.page) || 1)
  const size = Math.max(1, Number(q.page_size) || 50)
  return c.json({
    hymns: found.slice((page - 1) * size, page * size),
    total: found.length,
    page,
    page_size: size,
    total_pages: Math.ceil(found.length / size) || 1,
  })
})

app.get('/api/v1/get_hymns', (c) => {
  const q = c.req.query()
  const list = pickService(q.prima_domenica === 'true', parseFestivity(q.domenica_festiva, q.tipo_festivita))
  return c.json({ hymns: list, count: list.length })
})

app.get('/api/v1/get_hymns_smart', auth(), async (c) => {
  const q = c.req.query()
  const ward = await requireWard(c, q.ward_id)
  const festivity = parseFestivity(q.domenica_festiva, q.tipo_festivita)
  const first = q.prima_domenica === 'true'
  const list = pickService(first, festivity, await recentHymns(c, ward.id))
  const db = c.env.DB
  // batch() is one transaction, so max(id) is the selection just inserted.
  await db.batch([
    db
      .prepare('INSERT INTO hymn_selections (ward_id, selection_date, prima_domenica, domenica_festiva, tipo_festivita) VALUES (?, ?, ?, ?, ?)')
      .bind(ward.id, nextSunday(), Number(first), Number(!!festivity), festivity),
    ...list.map((h, i) =>
      db
        .prepare('INSERT INTO selected_hymns (selection_id, position, hymn_number) SELECT max(id), ?, ? FROM hymn_selections')
        .bind(i + 1, h.songNumber),
    ),
  ])
  return c.json({ hymns: list, count: list.length })
})

app.get('/api/v1/get_available_hymns', auth(), async (c) => {
  const q = c.req.query()
  const ward = await requireWard(c, q.ward_id)
  const recent = await recentHymns(c, ward.id)
  const list = candidates(Number(q.position), parseFestivity(q.domenica_festiva, q.tipo_festivita)).filter((h) => !recent.has(h.songNumber))
  return c.json({ hymns: list.sort((a, b) => a.songNumber - b.songNumber), count: list.length })
})

app.post('/api/v1/swap_hymn', auth(), async (c) => {
  const b = await body(c)
  const ward = await requireWard(c, b.ward_id)
  let hymn = byNumber.get(b.new_hymn_number)
  if (b.new_hymn_number && !hymn) fail(404, 'Inno non trovato')
  if (!hymn) {
    const recent = await recentHymns(c, ward.id)
    const all = candidates(b.position, parseFestivity(b.domenica_festiva, b.tipo_festivita)).filter((h) => h.songNumber !== b.current_hymn_number)
    const fresh = all.filter((h) => !recent.has(h.songNumber))
    hymn = sample(fresh.length ? fresh : all, 1)[0]
  }
  await c.env.DB.prepare(
    `UPDATE selected_hymns SET hymn_number = ? WHERE position = ? AND selection_id =
       (SELECT id FROM hymn_selections WHERE ward_id = ? ORDER BY selection_date DESC, id DESC LIMIT 1)`,
  )
    .bind(hymn!.songNumber, b.position, ward.id)
    .run()
  return c.json(hymn)
})

app.get('/api/v1/ward_history/:id{[0-9]+}', auth(), async (c) => {
  const ward = await requireWard(c, c.req.param('id'))
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, (SELECT json_group_array(json_array(position, hymn_number)) FROM selected_hymns WHERE selection_id = s.id) AS picks
     FROM hymn_selections s WHERE ward_id = ? ORDER BY selection_date DESC, id DESC LIMIT ?`,
  )
    .bind(ward.id, Math.min(50, Number(c.req.query('limit')) || 10))
    .all<{ selection_date: string; prima_domenica: number; domenica_festiva: number; tipo_festivita: string | null; picks: string }>()
  const history = results.map((s) => ({
    date: s.selection_date,
    prima_domenica: !!s.prima_domenica,
    domenica_festiva: !!s.domenica_festiva,
    tipo_festivita: s.tipo_festivita,
    hymns: (JSON.parse(s.picks) as [number, number][])
      .sort((a, b) => a[0] - b[0])
      .map(([position, n]) => ({
        position,
        hymn_number: n,
        hymn_title: byNumber.get(n)?.title,
        hymn_category: byNumber.get(n)?.bookSectionTitle,
      })),
  }))
  return c.json({ ward_id: ward.id, ward_name: ward.name, history, total_selections: history.length })
})

app.delete('/api/v1/ward_history/:id{[0-9]+}', auth(), async (c) => {
  const ward = await requireWard(c, c.req.param('id'))
  const { meta } = await c.env.DB.prepare(
    'DELETE FROM hymn_selections WHERE id = (SELECT id FROM hymn_selections WHERE ward_id = ? AND selection_date = ? ORDER BY id DESC LIMIT 1)',
  )
    .bind(ward.id, c.req.query('selection_date') ?? '')
    .run()
  if (!meta.changes) fail(404, 'Selezione non trovata')
  return c.json({ message: 'Selezione eliminata' })
})

export default app
