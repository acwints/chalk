import { createHmac, timingSafeEqual } from 'node:crypto'
import { error, uuid } from './http.mjs'

const paidStatuses = ['active', 'trialing', 'past_due']
const seatStorageBytes = 25 * 1024 ** 3
const maxSeats = 1000
const polarApiVersion = '2026-10'
const webhookToleranceSeconds = 300

// The workspace columns every access decision reads.
export const billingColumns = 'w.trial_ends_at, w.subscription_status, w.seats, w.paid_through, w.storage_limit_bytes'

function webhookKeys(secret) {
  const utf8 = Buffer.from(secret, 'utf8')
  const keys = [utf8]
  const raw = secret.startsWith('whsec_') ? secret.slice(6) : secret
  if (/^[A-Za-z0-9+/]+=*$/.test(raw) && raw.length % 4 === 0) {
    const decoded = Buffer.from(raw, 'base64')
    if (decoded.length > 0 && !decoded.equals(utf8)) keys.push(decoded)
  }
  return keys
}

export function createBilling({ pool, origin }) {
  const token = process.env.POLAR_ACCESS_TOKEN?.trim()
  const productId = process.env.POLAR_PRODUCT_ID?.trim()
  const webhookSecret = process.env.POLAR_WEBHOOK_SECRET?.trim()
  const server = process.env.POLAR_SERVER?.trim() === 'sandbox' ? 'sandbox' : 'production'
  const baseUrl = server === 'sandbox' ? 'https://sandbox-api.polar.sh/v1' : 'https://api.polar.sh/v1'
  const configuredModel = process.env.POLAR_PRICING_MODEL?.trim()
  let detectedModel = configuredModel === 'units' || configuredModel === 'seats' ? configuredModel : null
  // Trials only end once there is a way to pay.
  const enabled = Boolean(token && productId && webhookSecret)

  async function polar(method, path, body) {
    let response
    try {
      response = await fetch(`${baseUrl}/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Polar-Version': polarApiVersion,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw error(503, 'Billing is temporarily unavailable. Try again.')
    }
    const data = await response.json().catch(() => null)
    if (!response.ok || !data) {
      console.error('Polar request failed', method, path.split('/')[0], response.status, data?.error ?? data?.detail ?? '')
      throw error(503, 'Billing is temporarily unavailable. Try again.')
    }
    return data
  }

  async function pricingModel() {
    if (detectedModel) return detectedModel
    const product = await polar('GET', `products/${encodeURIComponent(productId)}`)
    const prices = Array.isArray(product.prices) ? product.prices.filter(p => !p.is_archived) : []
    detectedModel = prices.some(p => p.amount_type === 'unit_based') ? 'units' : 'seats'
    return detectedModel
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

  // Polar is the record of a subscription, so every signal re-reads it instead of trusting its own payload.
  async function reconcile(subscriptionId) {
    if (typeof subscriptionId !== 'string' || !uuid.test(subscriptionId)) return
    const subscription = await polar('GET', `subscriptions/${subscriptionId}`)
    if (subscription.product_id !== productId) return
    const workspaceId = subscription.metadata?.workspace_id
    if (typeof workspaceId !== 'string' || !uuid.test(workspaceId)) return
    const ended = subscription.ended_at && new Date(subscription.ended_at) <= new Date()
    const status = ended ? 'canceled' : subscription.status
    const periodEnd = subscription.current_period_end ?? subscription.trial_end ?? null
    const rawSeats = subscription.seats ?? subscription.units
    const seats = Math.min(Math.max(Number(rawSeats) || 1, 1), maxSeats)
    // A workspace keeps its live subscription when a signal about an older, ended one arrives late.
    await pool.query(
      `UPDATE workspaces SET polar_customer_id = $2, polar_subscription_id = $3, subscription_status = $4,
              seats = $5, paid_through = $6::timestamptz
       WHERE id = $1 AND (polar_subscription_id IS NULL OR polar_subscription_id = $3 OR $4 = ANY($7::text[]))`,
      [workspaceId, String(subscription.customer_id), subscription.id, status, seats, periodEnd, paidStatuses],
    )
  }

  // Standard Webhooks verification, accepting both base64-decoded (post-Sep 2026) and raw UTF-8 secrets.
  function verifiedEvent(payload, headers) {
    const id = headers.get('webhook-id') ?? ''
    const rawTimestamp = headers.get('webhook-timestamp') ?? ''
    const signatureHeader = headers.get('webhook-signature') ?? ''
    const timestamp = Number(rawTimestamp)
    if (!id || !rawTimestamp || !signatureHeader || !Number.isFinite(timestamp)
      || Math.abs(Date.now() / 1000 - timestamp) > webhookToleranceSeconds) {
      throw error(400, 'Invalid signature.')
    }
    const signedContent = `${id}.${Math.floor(timestamp)}.${payload}`
    const keys = webhookKeys(webhookSecret)
    const candidates = signatureHeader.split(' ')
      .filter(entry => entry.startsWith('v1,'))
      .map(entry => Buffer.from(entry.slice(3), 'base64'))
    const signed = keys.some(key => {
      const expected = createHmac('sha256', key).update(signedContent).digest()
      return candidates.some(candidate => candidate.length === expected.length && timingSafeEqual(candidate, expected))
    })
    if (!signed) throw error(400, 'Invalid signature.')
    return JSON.parse(payload)
  }

  async function ownedWorkspace(c) {
    const id = c.req.param('workspaceId')
    if (!uuid.test(id)) throw error(400, 'Invalid workspace.')
    const { rows: [workspace] } = await pool.query(
      `SELECT w.id, w.polar_customer_id, ${billingColumns},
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
      const model = await pricingModel()
      const minCount = Math.max(workspace.member_count, 1)
      const quantityFields = model === 'units'
        ? { units: minCount, min_units: minCount, max_units: 99 }
        : { seats: minCount, min_seats: minCount, max_seats: 99 }
      const remainingDays = Math.floor((new Date(workspace.trial_ends_at).getTime() - Date.now()) / 86_400_000)
      const body = {
        products: [productId],
        ...quantityFields,
        allow_discount_codes: true,
        metadata: { workspace_id: workspace.id },
        success_url: `${origin.origin}/app/?checkout={CHECKOUT_ID}&workspace=${workspace.id}`,
        return_url: new URL('/app/', origin).href,
        currency: 'usd',
        ...(workspace.polar_customer_id
          ? { customer_id: workspace.polar_customer_id }
          : { customer_email: c.get('user').email }),
        ...(remainingDays >= 1
          ? { allow_trial: true, trial_interval: 'day', trial_interval_count: remainingDays }
          : { allow_trial: false }),
      }
      const session = await polar('POST', 'checkouts/', body)
      if (!session?.url) throw error(503, 'Billing is temporarily unavailable. Try again.')
      return c.json({ url: session.url })
    })

    app.post('/api/workspaces/:workspaceId/billing/confirm', requireUser, async c => {
      const workspace = await ownedWorkspace(c)
      const { sessionId } = await c.req.json().catch(() => ({}))
      if (typeof sessionId !== 'string' || !uuid.test(sessionId)) throw error(400, 'Invalid checkout session.')
      const session = await polar('GET', `checkouts/${sessionId}`)
      if (session.metadata?.workspace_id !== workspace.id) throw error(404, 'Checkout session unavailable.')
      if (session.subscription_id) {
        await reconcile(session.subscription_id)
      } else if (session.customer_id && uuid.test(session.customer_id)) {
        const listed = await polar('GET', `subscriptions/?product_id=${encodeURIComponent(productId)}&customer_id=${encodeURIComponent(session.customer_id)}&limit=10`)
        const match = (listed.items ?? []).find(item => item.checkout_id === session.id || item.metadata?.workspace_id === workspace.id)
        if (match?.id) await reconcile(match.id)
      }
      return c.body(null, 204)
    })

    app.post('/api/workspaces/:workspaceId/billing/portal', requireUser, async c => {
      const workspace = await ownedWorkspace(c)
      if (!workspace.polar_customer_id) throw error(409, 'Subscribe first to manage billing.')
      const session = await polar('POST', 'customer-sessions/', {
        customer_id: workspace.polar_customer_id,
        return_url: new URL('/app/', origin).href,
      })
      if (!session?.customer_portal_url) throw error(503, 'Billing is temporarily unavailable. Try again.')
      return c.json({ url: session.customer_portal_url })
    })

    app.post('/api/polar/webhook', async c => {
      if (!enabled) throw error(404, 'Not found.')
      const event = verifiedEvent(await c.req.text(), c.req.raw.headers)
      const object = event?.data
      // Organization webhooks deliver events for every product in the Polar org; ignore other apps.
      if (object?.product_id && object.product_id !== productId) return c.json({ received: true })
      if (event?.type?.startsWith('subscription.')) await reconcile(object?.id)
      else if (event?.type === 'checkout.updated' || event?.type?.startsWith('order.')) {
        await reconcile(object?.subscription_id)
      }
      return c.json({ received: true })
    })
  }

  return { enabled, access, requireUsable, requireFreeSeat, storageLimit, summary, routes }
}
