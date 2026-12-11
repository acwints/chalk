import { createHmac, timingSafeEqual } from 'node:crypto'
import { error, uuid } from './http.mjs'

const paidStatuses = ['active', 'trialing', 'past_due']
const seatStorageBytes = 25 * 1024 ** 3
const maxSeats = 1000

// The workspace columns every access decision reads.
export const billingColumns = 'w.trial_ends_at, w.subscription_status, w.seats, w.paid_through, w.storage_limit_bytes'

export function createBilling({ pool, origin }) {
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  const price = process.env.STRIPE_PRICE_ID?.trim()
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  const portalConfiguration = process.env.STRIPE_PORTAL_CONFIGURATION?.trim()
  // Trials only end once there is a way to pay.
  const enabled = Boolean(key && price && webhookSecret)

  async function stripe(method, path, params) {
    let response
    try {
      response = await fetch(`https://api.stripe.com/v1/${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params ? new URLSearchParams(params) : undefined,
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw error(503, 'Billing is temporarily unavailable. Try again.')
    }
    const data = await response.json().catch(() => null)
    if (!response.ok || !data) {
      console.error('Stripe request failed', method, path.split('/')[0], response.status, data?.error?.code)
      throw error(503, 'Billing is temporarily unavailable. Try again.')
    }
    return data
  }

  /** 'open' while billing is off, otherwise 'active', 'trial', or 'paused'. */
  function access(workspace) {
    if (!enabled) return 'open'
    if (paidStatuses.includes(workspace.subscription_status)) return 'active'
    return new Date(workspace.trial_ends_at) > new Date() ? 'trial' : 'paused'
  }

  function requireUsable(workspace) {
    if (access(workspace) === 'paused') {
      throw error(402, 'This workspace’s free trial has ended. Subscribe to keep uploading and sharing.')
    }
  }

  function storageLimit(workspace) {
    const base = Number(workspace.storage_limit_bytes)
    return access(workspace) === 'active' ? Math.max(base, workspace.seats * seatStorageBytes) : base
  }

  /** Seats bind only on a paid workspace. A trial can add anyone, then pays for them at checkout. */
  function requireFreeSeat(workspace, occupied, message) {
    if (access(workspace) === 'active' && occupied >= workspace.seats) throw error(409, message)
  }

  function summary(workspace) {
    return {
      access: access(workspace),
      trial_ends_at: workspace.trial_ends_at,
      seats: workspace.seats,
      paid_through: workspace.paid_through,
    }
  }

  // Stripe is the record of a subscription, so every signal re-reads it instead of trusting its own payload.
  async function reconcile(subscriptionId) {
    if (typeof subscriptionId !== 'string' || !/^sub_\w+$/.test(subscriptionId)) return
    const subscription = await stripe('GET', `subscriptions/${subscriptionId}`)
    const workspaceId = subscription.metadata?.workspace_id
    const item = subscription.items?.data?.[0]
    if (typeof workspaceId !== 'string' || !uuid.test(workspaceId) || !item) return
    const periodEnd = subscription.current_period_end ?? item.current_period_end
    const seats = Math.min(Math.max(Number(item.quantity) || 1, 1), maxSeats)
    // A workspace keeps its live subscription when a signal about an older, ended one arrives late.
    await pool.query(
      `UPDATE workspaces SET stripe_customer_id = $2, stripe_subscription_id = $3, subscription_status = $4,
              seats = $5, paid_through = to_timestamp($6)
       WHERE id = $1 AND (stripe_subscription_id IS NULL OR stripe_subscription_id = $3 OR $4 = ANY($7::text[]))`,
      [workspaceId, String(subscription.customer), subscription.id, subscription.status, seats, periodEnd ?? null, paidStatuses],
    )
  }

  function verifiedEvent(payload, header) {
    const fields = new Map((header ?? '').split(',').map(field => field.split('=', 2)))
    const timestamp = Number(fields.get('t'))
    const expected = createHmac('sha256', webhookSecret).update(`${fields.get('t')}.${payload}`).digest()
    const signatures = (header ?? '').split(',').filter(field => field.startsWith('v1='))
      .map(field => Buffer.from(field.slice(3), 'hex'))
    const signed = signatures.some(signature => signature.length === expected.length && timingSafeEqual(signature, expected))
    if (!signed || !Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) {
      throw error(400, 'Invalid signature.')
    }
    return JSON.parse(payload)
  }

  async function ownedWorkspace(c) {
    const id = c.req.param('workspaceId')
    if (!uuid.test(id)) throw error(400, 'Invalid workspace.')
    const { rows: [workspace] } = await pool.query(
      `SELECT w.id, w.stripe_customer_id, ${billingColumns},
              (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id = w.id) AS member_count
       FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
       WHERE w.id = $1 AND m.user_id = $2 AND m.role = 'owner'`, [id, c.get('user').id],
    )
    if (!workspace) throw error(403, 'Only workspace owners can manage billing.')
    if (!enabled) throw error(409, 'Billing is not available yet.')
    return workspace
  }

  function routes(app, { requireUser }) {
    app.post('/api/workspaces/:workspaceId/billing/checkout', requireUser, async c => {
      const workspace = await ownedWorkspace(c)
      if (access(workspace) === 'active') throw error(409, 'This workspace already has a subscription.')
      const params = {
        mode: 'subscription',
        client_reference_id: workspace.id,
        'line_items[0][price]': price,
        'line_items[0][quantity]': String(workspace.member_count),
        'line_items[0][adjustable_quantity][enabled]': 'true',
        'line_items[0][adjustable_quantity][minimum]': String(workspace.member_count),
        'line_items[0][adjustable_quantity][maximum]': '99',
        'subscription_data[metadata][workspace_id]': workspace.id,
        allow_promotion_codes: 'true',
        success_url: `${origin.origin}/app/?checkout={CHECKOUT_SESSION_ID}&workspace=${workspace.id}`,
        cancel_url: new URL('/app/', origin).href,
      }
      if (workspace.stripe_customer_id) params.customer = workspace.stripe_customer_id
      else params.customer_email = c.get('user').email
      // Subscribing early keeps the rest of the trial. Stripe needs two days of notice for a trial end.
      const trialEnd = Math.floor(new Date(workspace.trial_ends_at).getTime() / 1000)
      if (trialEnd > Date.now() / 1000 + 49 * 3600) params['subscription_data[trial_end]'] = String(trialEnd)
      const session = await stripe('POST', 'checkout/sessions', params)
      return c.json({ url: session.url })
    })

    app.post('/api/workspaces/:workspaceId/billing/confirm', requireUser, async c => {
      const workspace = await ownedWorkspace(c)
      const { sessionId } = await c.req.json().catch(() => ({}))
      if (typeof sessionId !== 'string' || !/^cs_\w+$/.test(sessionId)) throw error(400, 'Invalid checkout session.')
      const session = await stripe('GET', `checkout/sessions/${sessionId}`)
      if (session.client_reference_id !== workspace.id) throw error(404, 'Checkout session unavailable.')
      await reconcile(session.subscription)
      return c.body(null, 204)
    })

    app.post('/api/workspaces/:workspaceId/billing/portal', requireUser, async c => {
      const workspace = await ownedWorkspace(c)
      if (!workspace.stripe_customer_id) throw error(409, 'Subscribe first to manage billing.')
      const params = { customer: workspace.stripe_customer_id, return_url: new URL('/app/', origin).href }
      if (portalConfiguration) params.configuration = portalConfiguration
      const session = await stripe('POST', 'billing_portal/sessions', params)
      return c.json({ url: session.url })
    })

    app.post('/api/stripe/webhook', async c => {
      if (!enabled) throw error(404, 'Not found.')
      const event = verifiedEvent(await c.req.text(), c.req.header('Stripe-Signature'))
      const object = event?.data?.object
      if (event?.type?.startsWith('customer.subscription.')) await reconcile(object?.id)
      else if (event?.type === 'checkout.session.completed' || event?.type?.startsWith('invoice.')) {
        await reconcile(object?.subscription ?? object?.parent?.subscription_details?.subscription)
      }
      return c.json({ received: true })
    })
  }

  return { enabled, access, requireUsable, requireFreeSeat, storageLimit, summary, routes }
}
