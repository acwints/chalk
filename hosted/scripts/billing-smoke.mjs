import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import pg from 'pg'
import { bucket, localHarness } from './harness.mjs'

const origin = 'http://127.0.0.1:55441'
const database = 'postgresql://chalk:chalk-local@127.0.0.1:55432/chalk'
const productId = '11111111-1111-4111-8111-111111111111'
const otherProductId = '99999999-9999-4999-8999-999999999999'
const customerId = '22222222-2222-4222-8222-222222222222'
const liveSubId = '33333333-3333-4333-8333-333333333333'
const oldSubId = '44444444-4444-4444-8444-444444444444'
const webhookSecret = `whsec_${Buffer.from('arrowclip-polar-local-secret').toString('base64')}`

assert.equal(process.env.DATABASE_URL, database, 'Billing smoke test requires the local database.')
Object.assign(process.env, {
  PORT: new URL(origin).port,
  BETTER_AUTH_URL: origin,
  POLAR_ACCESS_TOKEN: 'polar_oat_arrowclip_local',
  POLAR_PRODUCT_ID: productId,
  POLAR_WEBHOOK_SECRET: webhookSecret,
})

// Polar stays local: this fixture answers the five endpoints the API calls.
const subscriptions = new Map()
const checkouts = new Map()
const checkoutLog = []
const realFetch = globalThis.fetch
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin !== 'https://api.polar.sh') return realFetch(input, options)
  assert.equal(options.headers.Authorization, 'Bearer polar_oat_arrowclip_local')
  assert.equal(options.headers['Polar-Version'], '2026-10')
  const path = url.pathname.replace(/^\/v1\//, '')
  const body = options.body ? JSON.parse(options.body) : null
  if (options.method === 'GET' && path === `products/${productId}`) {
    return Response.json({
      id: productId,
      prices: [{ amount_type: 'unit_based', is_archived: false }],
    })
  }
  if (options.method === 'POST' && path === 'checkouts/') {
    const id = randomUUID()
    checkoutLog.push(body)
    checkouts.set(id, { id, metadata: body.metadata, customer_id: customerId, subscription_id: liveSubId })
    return Response.json({ id, url: `https://buy.polar.sh/polar_cl_${id}` })
  }
  if (options.method === 'GET' && path.startsWith('checkouts/')) {
    const checkout = checkouts.get(path.split('/')[1])
    return checkout ? Response.json(checkout) : Response.json({ detail: 'Not found' }, { status: 404 })
  }
  if (options.method === 'GET' && path.startsWith('subscriptions/')) {
    const subscription = subscriptions.get(path.split('/')[1])
    return subscription ? Response.json(subscription) : Response.json({ detail: 'Not found' }, { status: 404 })
  }
  if (options.method === 'POST' && path === 'customer-sessions/') {
    assert.equal(body.customer_id, customerId)
    return Response.json({ customer_portal_url: 'https://polar.sh/arrowclip/portal?customer_session_token=local' })
  }
  throw new Error(`Unexpected Polar request: ${options.method} ${path}`)
}

const { runId, request, client, post, expect, signIn } = localHarness({ app: origin, fetch: realFetch })
const db = new pg.Pool({ connectionString: database })
const video = Buffer.alloc(4096, 1)

function subscription(id, workspace, status, units, { product = productId, endedAt = null } = {}) {
  subscriptions.set(id, {
    id,
    status,
    product_id: product,
    customer_id: customerId,
    metadata: { workspace_id: workspace },
    units,
    seats: null,
    current_period_end: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    ended_at: endedAt,
  })
}

async function webhook(event, { secret = webhookSecret, legacy = false } = {}) {
  const payload = JSON.stringify(event)
  const id = `msg_${randomUUID()}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const key = legacy
    ? Buffer.from(secret, 'utf8')
    : Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${payload}`).digest('base64')
  const response = await request(`${origin}/api/polar/webhook`, {
    method: 'POST',
    body: payload,
    headers: {
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signature}`,
    },
  })
  await response.body?.cancel()
  return response.status
}

try {
  await import('../railway/server.mjs')
  // Earlier runs leave their workspaces behind; the Polar subscription ids this test reuses must be free.
  await db.query('UPDATE workspaces SET polar_customer_id = NULL, polar_subscription_id = NULL WHERE polar_customer_id = $1', [customerId])

  const owner = await signIn('billing-owner')
  const member = await signIn('billing-member')
  const extra = await signIn('billing-extra')
  const guest = client()
  const workspace = await expect(post(owner.call, '/api/workspaces'), 201, 'Create a workspace')
  const base = `/api/workspaces/${workspace}`
  const state = async () => (await expect(owner.call('/api/workspaces'), 200, 'Read workspaces')).find(entry => entry.id === workspace)
  const trial = await state()
  assert.equal(trial.access, 'trial')
  const days = (new Date(trial.trial_ends_at) - Date.now()) / 86_400_000
  assert.ok(days > 6.99 && days <= 7, 'A new workspace gets seven days')
  const second = await expect(post(owner.call, '/api/workspaces', { name: 'Second' }), 201, 'Create another workspace')
  const all = await expect(owner.call('/api/workspaces'), 200, 'Read both workspaces')
  assert.equal(all.find(entry => entry.id === second).trial_ends_at, trial.trial_ends_at, 'A second workspace shares the first trial')

  const { id } = await expect(post(owner.call, `${base}/recordings`, {
    title: 'Billing smoke', contentType: 'video/mp4', byteSize: video.length,
  }), 201, 'Upload during the trial')
  const plan = await expect(post(owner.call, `/api/recordings/${id}/upload`), 200, 'Sign the upload')
  assert.equal(new URL(plan.parts[0].url).origin, bucket)
  const stored = await request(plan.parts[0].url, { method: 'PUT', headers: { Origin: origin }, body: video })
  assert.ok(stored.ok)
  await stored.body?.cancel()
  await expect(post(owner.call, `/api/recordings/${id}/finish`), 204, 'Finish the upload')
  const link = await expect(post(owner.call, `/api/recordings/${id}/share`), 200, 'Share during the trial')
  await expect(post(guest, '/api/view-recording', { token: link }), 200, 'Guests watch during the trial')

  const inviteMember = await expect(post(owner.call, `${base}/invites`, { email: member.email }), 201, 'Invite freely during the trial')
  await expect(post(member.call, '/api/workspace-invites/accept', { token: inviteMember }), 200, 'Join during the trial')
  await expect(post(member.call, `${base}/billing/checkout`), 403, 'Only the owner can subscribe')
  const { url } = await expect(post(owner.call, `${base}/billing/checkout`), 200, 'Start checkout')
  const checkoutId = [...checkouts.keys()][0]
  assert.equal(url, `https://buy.polar.sh/polar_cl_${checkoutId}`)
  const [checkout] = checkoutLog
  assert.deepEqual(checkout.products, [productId])
  assert.equal(checkout.units, 2, 'Checkout starts at one seat per member')
  assert.equal(checkout.min_units, 2)
  assert.equal(checkout.max_units, 99)
  assert.equal(checkout.metadata.workspace_id, workspace)
  assert.equal(checkout.customer_email, owner.email)
  assert.equal(checkout.success_url, `${origin}/app/?checkout={CHECKOUT_ID}&workspace=${workspace}`)
  assert.equal(checkout.allow_trial, true)
  assert.equal(checkout.trial_interval, 'day')
  assert.equal(checkout.trial_interval_count, 6, 'Subscribing early carries remaining trial days')

  await db.query("UPDATE workspaces SET trial_ends_at = now() - interval '1 minute' WHERE id = $1", [workspace])
  assert.equal((await state()).access, 'paused')
  await expect(post(owner.call, `${base}/recordings`, {
    title: 'After the trial', contentType: 'video/mp4', byteSize: video.length,
  }), 402, 'Uploads pause after the trial')
  await expect(post(owner.call, `/api/recordings/${id}/share`), 402, 'Sharing pauses after the trial')
  await expect(post(guest, '/api/view-recording', { token: link }), 402, 'Viewing links pause after the trial')
  assert.equal((await request(`${origin}/api/share/${link}/card`)).status, 404, 'Paused links have no preview')
  await expect(post(member.call, '/api/view-recording', { recordingId: id }), 200, 'Members can still watch')
  await post(owner.call, `${base}/billing/checkout`)
  assert.equal(checkoutLog[1].allow_trial, false, 'An ended trial is charged at checkout')

  subscription(liveSubId, workspace, 'active', 2)
  await expect(post(owner.call, `${base}/billing/confirm`, { sessionId: checkoutId }), 204, 'Confirm checkout')
  await expect(post(member.call, `${base}/billing/confirm`, { sessionId: checkoutId }), 403, 'Only the owner confirms checkout')
  const paid = await state()
  assert.deepEqual([paid.access, paid.seats, paid.member_count], ['active', 2, 2])
  assert.ok(new Date(paid.paid_through) > new Date())
  assert.equal((await expect(owner.call(`${base}/storage`), 200, 'Read paid storage')).limit_bytes, 2 * 25 * 1024 ** 3)
  await expect(post(guest, '/api/view-recording', { token: link }), 200, 'Viewing links resume once paid')
  assert.equal(await expect(post(owner.call, `/api/recordings/${id}/share`), 200, 'Copy the link once paid'), link)
  await expect(post(owner.call, `${base}/billing/checkout`), 409, 'A paid workspace cannot check out twice')
  assert.equal(
    (await expect(post(owner.call, `${base}/billing/portal`), 200, 'Open the billing portal')).url,
    'https://polar.sh/arrowclip/portal?customer_session_token=local',
  )

  await expect(post(owner.call, `${base}/invites`, { email: extra.email }), 409, 'Invites need a free seat')
  assert.equal(await webhook({ type: 'subscription.updated', data: { id: liveSubId, product_id: productId } }, { secret: 'whsec_wrong' }), 400, 'Reject an unsigned webhook')

  // Ignore events belonging to other apps in the same Polar organization.
  subscription(liveSubId, workspace, 'canceled', 1, { product: otherProductId })
  assert.equal(await webhook({ type: 'subscription.revoked', data: { id: liveSubId, product_id: otherProductId } }), 200)
  assert.equal((await state()).access, 'active', 'Events for other Polar products never touch Arrowclip')

  subscription(liveSubId, workspace, 'active', 3)
  assert.equal(await webhook({ type: 'subscription.updated', data: { id: liveSubId, product_id: productId } }), 200)
  assert.equal((await state()).seats, 3, 'A webhook syncs added seats')

  // Verify legacy UTF-8 Polar webhook signatures are also accepted.
  const inviteExtra = await expect(post(owner.call, `${base}/invites`, { email: extra.email }), 201, 'Invite into the new seat')
  subscription(liveSubId, workspace, 'active', 2)
  assert.equal(await webhook({ type: 'order.paid', data: { subscription_id: liveSubId, product_id: productId } }, { legacy: true }), 200)
  await expect(post(extra.call, '/api/workspace-invites/accept', { token: inviteExtra }), 409, 'Joining needs a free seat')

  subscription(oldSubId, workspace, 'canceled', 1)
  assert.equal(await webhook({ type: 'subscription.revoked', data: { id: oldSubId, product_id: productId } }), 200)
  assert.equal((await state()).access, 'active', 'A late signal about an old subscription changes nothing')

  subscription(liveSubId, workspace, 'canceled', 2, { endedAt: new Date(Date.now() - 1000).toISOString() })
  assert.equal(await webhook({ type: 'subscription.revoked', data: { id: liveSubId, product_id: productId } }), 200)
  assert.equal((await state()).access, 'paused', 'Revoking pauses the workspace')
  console.log('PASS: Arrowclip Polar trial, checkout, paused access, seats, webhooks, org isolation, and customer portal.')
} finally {
  await db.query('delete from "user" where email like $1', [`arrowclip-billing-%-${runId}@example.com`])
  await db.end()
  process.kill(process.pid, 'SIGTERM')
}
