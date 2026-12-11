import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import pg from 'pg'
import { bucket, localHarness } from './harness.mjs'

const origin = 'http://127.0.0.1:55441'
const database = 'postgresql://chalk:chalk-local@127.0.0.1:55432/chalk'
const webhookSecret = 'whsec_arrowclip_local'
assert.equal(process.env.DATABASE_URL, database, 'Billing smoke test requires the local database.')
Object.assign(process.env, {
  PORT: new URL(origin).port,
  BETTER_AUTH_URL: origin,
  STRIPE_SECRET_KEY: 'sk_test_arrowclip_local',
  STRIPE_PRICE_ID: 'price_arrowclip_local',
  STRIPE_WEBHOOK_SECRET: webhookSecret,
})

// Stripe stays local: this fixture answers the four calls the API makes.
const subscriptions = new Map()
const checkouts = []
const realFetch = globalThis.fetch
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin !== 'https://api.stripe.com') return realFetch(input, options)
  assert.equal(options.headers.Authorization, 'Bearer sk_test_arrowclip_local')
  const path = url.pathname.replace('/v1/', '')
  const params = Object.fromEntries(new URLSearchParams(options.body ?? ''))
  if (options.method === 'POST' && path === 'checkout/sessions') {
    checkouts.push(params)
    return Response.json({ id: `cs_test_${checkouts.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${checkouts.length}` })
  }
  if (options.method === 'GET' && path.startsWith('checkout/sessions/cs_test_')) {
    const checkout = checkouts[Number(path.split('_').pop()) - 1]
    return Response.json({ client_reference_id: checkout.client_reference_id, subscription: 'sub_live' })
  }
  if (options.method === 'GET' && path.startsWith('subscriptions/')) {
    const subscription = subscriptions.get(path.split('/')[1])
    return subscription ? Response.json(subscription) : Response.json({ error: { code: 'resource_missing' } }, { status: 404 })
  }
  if (options.method === 'POST' && path === 'billing_portal/sessions') {
    assert.equal(params.customer, 'cus_local')
    return Response.json({ url: 'https://billing.stripe.com/p/session/local' })
  }
  throw new Error(`Unexpected Stripe request: ${options.method} ${path}`)
}

const { runId, request, client, post, expect, signIn } = localHarness({ app: origin, fetch: realFetch })
const db = new pg.Pool({ connectionString: database })
// Earlier runs leave their workspaces behind; the Stripe ids this test reuses must be free.
await db.query("UPDATE workspaces SET stripe_customer_id = NULL, stripe_subscription_id = NULL WHERE stripe_customer_id = 'cus_local'")
const video = Buffer.alloc(4096, 1)

function subscription(id, workspace, status, quantity) {
  subscriptions.set(id, {
    id, status, customer: 'cus_local', metadata: { workspace_id: workspace },
    items: { data: [{ quantity, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400 }] },
  })
}

async function webhook(event, secret = webhookSecret) {
  const payload = JSON.stringify(event)
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')
  const response = await request(`${origin}/api/stripe/webhook`, {
    method: 'POST', body: payload, headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` },
  })
  await response.body?.cancel()
  return response.status
}

try {
  await import('../railway/server.mjs')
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
  assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_1')
  const [checkout] = checkouts
  assert.equal(checkout.client_reference_id, workspace)
  assert.equal(checkout['line_items[0][price]'], 'price_arrowclip_local')
  assert.equal(checkout['line_items[0][quantity]'], '2', 'Checkout starts at one seat per member')
  assert.equal(checkout['line_items[0][adjustable_quantity][minimum]'], '2')
  assert.equal(checkout['subscription_data[metadata][workspace_id]'], workspace)
  assert.equal(checkout.customer_email, owner.email)
  assert.equal(checkout.success_url, `${origin}/app/?checkout={CHECKOUT_SESSION_ID}&workspace=${workspace}`)
  assert.equal(Number(checkout['subscription_data[trial_end]']), Math.floor(new Date(trial.trial_ends_at) / 1000), 'Subscribing early keeps the trial')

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
  assert.equal(checkouts[1]['subscription_data[trial_end]'], undefined, 'An ended trial is charged at checkout')

  subscription('sub_live', workspace, 'active', 2)
  await expect(post(owner.call, `${base}/billing/confirm`, { sessionId: 'cs_test_1' }), 204, 'Confirm checkout')
  await expect(post(member.call, `${base}/billing/confirm`, { sessionId: 'cs_test_1' }), 403, 'Only the owner confirms checkout')
  const paid = await state()
  assert.deepEqual([paid.access, paid.seats, paid.member_count], ['active', 2, 2])
  assert.ok(new Date(paid.paid_through) > new Date())
  assert.equal((await expect(owner.call(`${base}/storage`), 200, 'Read paid storage')).limit_bytes, 2 * 25 * 1024 ** 3)
  await expect(post(guest, '/api/view-recording', { token: link }), 200, 'Viewing links resume once paid')
  assert.equal(await expect(post(owner.call, `/api/recordings/${id}/share`), 200, 'Copy the link once paid'), link)
  await expect(post(owner.call, `${base}/billing/checkout`), 409, 'A paid workspace cannot check out twice')
  assert.equal((await expect(post(owner.call, `${base}/billing/portal`), 200, 'Open the billing portal')).url, 'https://billing.stripe.com/p/session/local')

  await expect(post(owner.call, `${base}/invites`, { email: extra.email }), 409, 'Invites need a free seat')
  assert.equal(await webhook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_live' } } }, 'whsec_wrong'), 400, 'Reject an unsigned webhook')
  subscription('sub_live', workspace, 'active', 3)
  assert.equal(await webhook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_live' } } }), 200)
  assert.equal((await state()).seats, 3, 'A webhook syncs added seats')
  const inviteExtra = await expect(post(owner.call, `${base}/invites`, { email: extra.email }), 201, 'Invite into the new seat')
  subscription('sub_live', workspace, 'active', 2)
  assert.equal(await webhook({ type: 'invoice.paid', data: { object: { subscription: 'sub_live' } } }), 200)
  await expect(post(extra.call, '/api/workspace-invites/accept', { token: inviteExtra }), 409, 'Joining needs a free seat')

  subscription('sub_old', workspace, 'canceled', 1)
  assert.equal(await webhook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_old' } } }), 200)
  assert.equal((await state()).access, 'active', 'A late signal about an old subscription changes nothing')
  subscription('sub_live', workspace, 'canceled', 2)
  assert.equal(await webhook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_live' } } }), 200)
  assert.equal((await state()).access, 'paused', 'Canceling pauses the workspace')
  console.log('PASS: Arrowclip trial, checkout, paused access, seats, webhooks, and the billing portal.')
} finally {
  await db.query('delete from "user" where email like $1', [`arrowclip-billing-%-${runId}@example.com`])
  await db.end()
  process.kill(process.pid, 'SIGTERM')
}
