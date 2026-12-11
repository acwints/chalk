import { randomBytes } from 'node:crypto'
import { billingColumns } from './billing.mjs'
import { digest, error, linkToken, transaction, uuid } from './http.mjs'

function workspaceId(c) {
  const id = c.req.param('workspaceId')
  if (!uuid.test(id)) throw error(400, 'Invalid workspace.')
  return id
}

async function body(c) {
  try {
    const value = await c.req.json()
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // Malformed JSON and other body shapes receive the same response.
  }
  throw error(400, 'Invalid request body.')
}

const memberCount = '(SELECT count(*)::int FROM public.workspace_members x WHERE x.workspace_id = w.id)'

export function workspaceRoutes(app, { pool, requireUser, billing }) {
  app.get('/api/workspaces', requireUser, async c => {
    const { rows } = await pool.query(`
      select w.id, w.name, m.role, ${billingColumns}, ${memberCount} as member_count
      from public.workspace_members m
      join public.workspaces w on w.id = m.workspace_id
      where m.user_id = $1
      order by w.created_at, w.id
    `, [c.get('user').id])
    return c.json(rows.map(row => ({
      id: row.id, name: row.name, role: row.role, member_count: row.member_count, ...billing.summary(row),
    })))
  })

  app.post('/api/workspaces', requireUser, async c => {
    const user = c.get('user')
    const { name } = await body(c)
    // A first workspace needs no naming step.
    // "Riley’s Workspace" from the person's name, or from the first word of their email address.
    const first = user.name?.trim().split(/\s+/)[0] || user.email.split('@')[0].split(/[^\p{L}]+/u).find(Boolean)
    const fallback = first ? `${first[0].toUpperCase()}${first.slice(1)}’s Workspace` : 'My Workspace'
    const label = name === undefined ? [...fallback].slice(0, 100).join('') : typeof name === 'string' ? name.trim() : ''
    if (!label || [...label].length > 100 || label.includes('\0')) {
      throw error(400, 'Enter a workspace name of 1 to 100 characters.')
    }
    // One trial per person: another workspace shares the clock of the first one they own.
    const { rows } = await pool.query(`
      with workspace as (
        insert into public.workspaces (name, trial_ends_at)
        select $1, coalesce(min(w.trial_ends_at), now() + interval '7 days')
        from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
        where m.user_id = $2 and m.role = 'owner'
        returning id
      )
      insert into public.workspace_members (workspace_id, user_id, role)
      select id, $2, 'owner' from workspace
      returning workspace_id
    `, [label, user.id])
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
    if (!rows.length) throw error(403, 'Only workspace owners can view the member roster.')
    return c.json(rows)
  })

  app.post('/api/workspaces/:workspaceId/invites', requireUser, async c => {
    const id = workspaceId(c)
    const { email } = await body(c)
    const recipient = typeof email === 'string' ? email.trim() : ''
    if (recipient.length > 254 || recipient.includes('\0') || !/^[^\s@]+@[^\s@]+$/u.test(recipient)) {
      throw error(400, 'Enter a valid email address.')
    }
    const token = randomBytes(32).toString('hex')
    await transaction(pool, async db => {
      const { rows: [workspace] } = await db.query(`
        select ${billingColumns}, ${memberCount} + (
          select count(*)::int from public.workspace_invites i
          where i.workspace_id = w.id and i.expires_at > now() and i.email <> lower($3)
        ) as occupied
        from public.workspaces w join public.workspace_members m on m.workspace_id = w.id
        where w.id = $1 and m.user_id = $2 and m.role = 'owner'
        for no key update of w
      `, [id, c.get('user').id, recipient])
      if (!workspace) throw error(403, 'Only workspace owners can invite members.')
      billing.requireFreeSeat(workspace, workspace.occupied,
        `All ${workspace.seats} seats are in use. Add a seat in Billing to invite someone.`)
      await db.query(`
        insert into public.workspace_invites (workspace_id, email, token_hash, expires_at)
        values ($1, lower($2), $3, now() + interval '7 days')
        on conflict (workspace_id, email) do update
        set token_hash = excluded.token_hash, expires_at = excluded.expires_at
      `, [id, recipient, digest(token)])
    })
    return c.json(token, 201)
  })

  app.post('/api/workspace-invites/accept', requireUser, async c => {
    const user = c.get('user')
    const unavailable = () => error(400, 'This invitation is unavailable for your email address.')
    const { token } = await body(c)
    if (typeof token !== 'string' || !linkToken.test(token)) throw unavailable()
    const joined = await transaction(pool, async db => {
      const { rows: [workspace] } = await db.query(`
        select ${billingColumns}, ${memberCount} as occupied
        from public.workspace_invites i join public.workspaces w on w.id = i.workspace_id
        where i.token_hash = $1 for no key update of w
      `, [digest(token)])
      if (!workspace) throw unavailable()
      billing.requireFreeSeat(workspace, workspace.occupied,
        'This workspace has no free seats. Ask its owner to add one.')
      const { rows } = await db.query(`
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
      `, [digest(token), user.id])
      return rows[0]?.workspace_id
    })
    if (!joined) throw unavailable()
    return c.json(joined)
  })

  app.delete('/api/workspaces/:workspaceId/members/:userId', requireUser, async c => {
    const id = workspaceId(c)
    const userId = c.req.param('userId')
    if (!userId || userId.length > 255 || userId.includes('\0')) {
      throw error(400, 'Invalid member.')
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
    if (!result.authorized) throw error(403, 'Only workspace owners can remove members.')
    if (result.removing_owner) throw error(400, 'The workspace owner cannot be removed.')
    return c.body(null, 204)
  })
}
