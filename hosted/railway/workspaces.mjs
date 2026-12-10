import { createHash, randomBytes } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const inviteToken = /^[0-9a-f]{64}$/

function workspaceId(c) {
  const id = c.req.param('workspaceId')
  if (!uuid.test(id)) throw new HTTPException(400, { message: 'Invalid workspace.' })
  return id
}

async function body(c) {
  try {
    const value = await c.req.json()
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // Malformed JSON and other body shapes receive the same response.
  }
  throw new HTTPException(400, { message: 'Invalid request body.' })
}

function hashToken(token) {
  return createHash('sha256').update(token).digest()
}

export function workspaceRoutes(app, { pool, requireUser }) {
  app.get('/api/workspaces', requireUser, async c => {
    const { rows } = await pool.query(`
      select w.id, w.name, m.role
      from public.workspace_members m
      join public.workspaces w on w.id = m.workspace_id
      where m.user_id = $1
      order by w.name, w.id
    `, [c.get('user').id])
    return c.json(rows)
  })

  app.post('/api/workspaces', requireUser, async c => {
    const { name } = await body(c)
    const label = typeof name === 'string' ? name.trim() : ''
    if (!label || [...label].length > 100 || label.includes('\0')) {
      throw new HTTPException(400, { message: 'Enter a workspace name of 1 to 100 characters.' })
    }
    const { rows } = await pool.query(`
      with workspace as (
        insert into public.workspaces (name) values ($1) returning id
      )
      insert into public.workspace_members (workspace_id, user_id, role)
      select id, $2, 'owner' from workspace
      returning workspace_id
    `, [label, c.get('user').id])
    return c.json(rows[0].workspace_id, 201)
  })

  app.get('/api/workspaces/:workspaceId/members', requireUser, async c => {
    const { rows } = await pool.query(`
      select member.user_id, u.email, member.role
      from public.workspace_members owner
      join public.workspace_members member on member.workspace_id = owner.workspace_id
      join public."user" u on u.id = member.user_id
      where owner.workspace_id = $1 and owner.user_id = $2 and owner.role = 'owner'
      order by member.role desc, u.email
    `, [workspaceId(c), c.get('user').id])
    if (!rows.length) throw new HTTPException(403, { message: 'Only workspace owners can view the member roster.' })
    return c.json(rows)
  })

  app.post('/api/workspaces/:workspaceId/invites', requireUser, async c => {
    const id = workspaceId(c)
    const { email } = await body(c)
    const recipient = typeof email === 'string' ? email.trim() : ''
    if (recipient.length > 254 || recipient.includes('\0') || !/^[^\s@]+@[^\s@]+$/u.test(recipient)) {
      throw new HTTPException(400, { message: 'Enter a valid email address.' })
    }
    const token = randomBytes(32).toString('hex')
    const { rowCount } = await pool.query(`
      with owner as (
        select workspace_id from public.workspace_members
        where workspace_id = $1 and user_id = $2 and role = 'owner'
        for key share
      )
      insert into public.workspace_invites (workspace_id, email, token_hash, expires_at)
      select workspace_id, lower($3), $4, now() + interval '7 days' from owner
      on conflict (workspace_id, email) do update
      set token_hash = excluded.token_hash, expires_at = excluded.expires_at
    `, [id, c.get('user').id, recipient, hashToken(token)])
    if (!rowCount) throw new HTTPException(403, { message: 'Only workspace owners can invite members.' })
    return c.json(token, 201)
  })

  app.post('/api/workspace-invites/accept', requireUser, async c => {
    const user = c.get('user')
    if (!user.emailVerified) {
      throw new HTTPException(403, { message: 'Sign in with the confirmed email address on the invitation.' })
    }
    const { token } = await body(c)
    if (typeof token !== 'string' || !inviteToken.test(token)) {
      throw new HTTPException(400, { message: 'This invitation is unavailable for your email address.' })
    }
    const { rows } = await pool.query(`
      with invitation as (
        delete from public.workspace_invites i
        using public."user" u
        where i.token_hash = $1 and u.id = $2 and u."emailVerified"
          and i.email = lower(u.email) and i.expires_at > now()
        returning i.workspace_id
      ), membership as (
        insert into public.workspace_members (workspace_id, user_id, role)
        select workspace_id, $2, 'member' from invitation
        on conflict (workspace_id, user_id) do nothing
      )
      select workspace_id from invitation
    `, [hashToken(token), user.id])
    if (!rows.length) {
      throw new HTTPException(400, { message: 'This invitation is unavailable for your email address.' })
    }
    return c.json(rows[0].workspace_id)
  })

  app.delete('/api/workspaces/:workspaceId/members/:userId', requireUser, async c => {
    const id = workspaceId(c)
    const userId = c.req.param('userId')
    if (!userId || userId.length > 255 || userId.includes('\0')) {
      throw new HTTPException(400, { message: 'Invalid member.' })
    }
    const { rows: [result] } = await pool.query(`
      with owner as (
        select workspace_id from public.workspace_members
        where workspace_id = $1 and user_id = $2 and role = 'owner'
        for key share
      ), removal as (
        delete from public.workspace_members member
        using owner
        where member.workspace_id = owner.workspace_id and member.user_id = $3 and member.role = 'member'
      )
      select exists (select 1 from owner) as authorized,
             exists (
               select 1 from public.workspace_members
               where workspace_id = $1 and user_id = $3 and role = 'owner'
             ) as removing_owner
    `, [id, c.get('user').id, userId])
    if (!result.authorized) throw new HTTPException(403, { message: 'Only workspace owners can remove members.' })
    if (result.removing_owner) throw new HTTPException(400, { message: 'The workspace owner cannot be removed.' })
    return c.body(null, 204)
  })
}
