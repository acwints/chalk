import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

const app = 'http://127.0.0.1:5173'
const api = process.env.CHALK_SMOKE_API_URL || 'http://127.0.0.1:55439'
const mailpit = 'http://127.0.0.1:55434'
const bucket = 'http://127.0.0.1:55436'
const db = new pg.Pool({ connectionString: 'postgresql://chalk:chalk-local@127.0.0.1:55432/chalk' })
const mib = 1024 * 1024
const runId = randomUUID()
assert.ok(api === app || api === 'http://127.0.0.1:55439', 'Smoke tests require the local Arrowclip API or Vite proxy.')

function request(input, options) {
  const url = new URL(input)
  assert.ok([api, mailpit, bucket].includes(url.origin), 'Smoke test requests must stay on local services.')
  return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) })
}

function client() {
  const cookies = new Map()
  return async (path, { method = 'GET', json, origin = app } = {}) => {
    const headers = new Headers({ Origin: origin })
    if (json !== undefined) headers.set('Content-Type', 'application/json')
    if (cookies.size) {
      headers.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))
    }
    const response = await request(`${api}${path}`, { method, headers, body: JSON.stringify(json) })
    for (const cookie of response.headers.getSetCookie()) {
      const [nameValue] = cookie.split(';', 1)
      const separator = nameValue.indexOf('=')
      const name = nameValue.slice(0, separator)
      const value = nameValue.slice(separator + 1)
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return response
  }
}

function post(call, path, json = {}) {
  return call(path, { method: 'POST', json })
}

async function expect(response, status, label) {
  const result = await response
  assert.equal(result.status, status, label)
  if (status === 204) return
  if (!result.ok) {
    await result.body?.cancel()
    return
  }
  return result.json()
}

async function mail(path) {
  return expect(request(`${mailpit}/api/v1/${path}`), 200, 'Read local Mailpit')
}

async function signIn(role) {
  const call = client()
  const email = `arrowclip-${role}-${runId}@example.com`
  await expect(post(call, '/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }), 200, `Send ${role} code`)
  for (let attempt = 0; attempt < 60; attempt++) {
    const { messages } = await mail('messages')
    const message = messages.find(({ To }) => To?.some(({ Address }) => Address === email))
    if (message) {
      const { Text } = await mail(`message/${encodeURIComponent(message.ID)}`)
      const otp = Text?.match(/Your Arrowclip sign-in code is (\d{6})\b/)?.[1]
      assert.ok(otp, `Mailpit delivered an unexpected ${role} code template.`)
      const { user } = await expect(post(call, '/api/auth/sign-in/email-otp', { email, otp }), 200, `Sign in ${role}`)
      assert.ok(user.emailVerified, `Verify ${role} email during sign-in`)
      const session = await expect(call('/api/auth/get-session'), 200, `Load ${role} session cookie`)
      assert.equal(session.user.id, user.id)
      return { call, email, id: user.id }
    }
    await delay(250)
  }
  throw new Error(`Mailpit did not receive the ${role} code.`)
}

function partUrl(part) {
  const url = new URL(part.url)
  assert.ok(url.origin === bucket, 'Use the local recording bucket for signed uploads.')
  assert.equal(url.searchParams.get('partNumber'), String(part.number), 'Sign the expected part number.')
  const signedHeaders = url.searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? []
  assert.ok(signedHeaders.includes('content-length'), 'Sign the expected part length.')
  return url
}

function putPart(url, bytes) {
  return request(url, { method: 'PUT', headers: { Origin: app }, body: bytes })
}

async function expectPlayback(call, path, target, title, transcript, video) {
  const response = await post(call, path, target)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const shared = await expect(response, 200, 'Authorize playback')
  assert.equal(shared.title, title)
  assert.equal(shared.transcript, transcript)
  const url = new URL(shared.videoUrl)
  assert.ok(url.origin === bucket, 'Play directly from the local recording bucket.')
  const media = await request(url, { headers: { Range: 'bytes=0-63' } })
  assert.equal(media.status, 206, 'Signed playback supports byte ranges')
  assert.equal(media.headers.get('Content-Range'), `bytes 0-63/${video.length}`)
  assert.ok(Buffer.from(await media.arrayBuffer()).equals(video.subarray(0, 64)), 'Playback returns the expected MP4 bytes.')
  url.search = ''
  const unsigned = await request(url)
  assert.equal(unsigned.status, 403, 'Unsigned object access is denied.')
  await unsigned.body?.cancel()
}

async function smoke(video) {
  const owner = await signIn('owner')
  const member = await signIn('member')
  const outsider = await signIn('outsider')
  const guest = client()
  const workspace = await expect(post(owner.call, '/api/workspaces', { name: `Arrowclip smoke ${runId}` }), 201, 'Create workspace')
  const otherWorkspace = await expect(post(outsider.call, '/api/workspaces', { name: `Other ${runId}` }), 201, 'Create a separate workspace')
  assert.notEqual(workspace, otherWorkspace)

  const base = `/api/workspaces/${workspace}`
  await expect(owner.call(`${base}/invites`, {
    method: 'POST', origin: 'http://127.0.0.1:9', json: { email: member.email },
  }), 403, 'Reject cross-origin mutation with a valid session cookie')
  const token = await expect(post(owner.call, `${base}/invites`, { email: member.email.toUpperCase() }), 201, 'Create invite')
  const accept = '/api/workspace-invites/accept'
  await expect(post(guest, accept, { token }), 401, 'Reject unauthenticated invite acceptance')
  await expect(post(outsider.call, accept, { token }), 400, 'Reject invite acceptance by a different email')
  const concurrent = await Promise.all([post(member.call, accept, { token }), post(member.call, accept, { token })])
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 400], 'Invite succeeds exactly once')
  assert.equal(await expect(concurrent.find(result => result.ok), 200, 'Accept invite'), workspace)
  await concurrent.find(result => !result.ok).body?.cancel()
  await expect(post(member.call, `${base}/invites`, { email: outsider.email }), 403, 'Only owners can invite')
  await expect(member.call(`${base}/members`), 403, 'Only owners can read the member roster')
  const roster = await expect(owner.call(`${base}/members`), 200, 'Owner reads the member roster')
  assert.deepEqual(roster.map(person => [person.user_id, person.role]), [[owner.id, 'owner'], [member.id, 'member']])
  const outsiderWorkspaces = await expect(outsider.call('/api/workspaces'), 200, 'Read outsider workspace list')
  assert.deepEqual(outsiderWorkspaces.map(entry => entry.id), [otherWorkspace])

  const usage = () => expect(owner.call(`${base}/storage`), 200, 'Read workspace storage usage')
  assert.deepEqual(await usage(), { used_bytes: 0, limit_bytes: 5 * 1024 * mib })
  const title = 'Arrowclip smoke video'
  const transcript = 'This is the smoke test transcript.'
  const metadata = { title, transcript, contentType: 'video/mp4', byteSize: video.length }
  await expect(post(outsider.call, `${base}/recordings`, metadata), 404, 'Reject cross-workspace reservation')
  await expect(post(owner.call, `${base}/recordings`, { ...metadata, byteSize: 250 * mib + 1 }), 400, 'Enforce the video size limit')
  const { id } = await expect(post(owner.call, `${base}/recordings`, metadata), 201, 'Reserve recording')
  const recording = `/api/recordings/${id}`
  const view = '/api/view-recording'
  const privateTarget = { recordingId: id }
  assert.equal((await usage()).used_bytes, video.length, 'Reserve the exact upload size')
  assert.deepEqual(await expect(member.call(`${base}/recordings`), 200, 'List member recordings'), [], 'Keep pending recording private')
  await expect(guest(`${base}/recordings`), 401, 'Reject unauthenticated recording listing')
  await expect(post(owner.call, `${recording}/finish`), 409, 'Reject completion before upload')
  await expect(post(member.call, `${recording}/upload`), 404, 'Only the uploader can request upload URLs')
  await expect(post(outsider.call, `${recording}/upload`), 404, 'Reject cross-workspace upload signing')
  await expect(post(owner.call, view, privateTarget), 404, 'Reject playback before completion')

  const first = await expect(post(owner.call, `${recording}/upload`), 200, 'Request multipart upload')
  assert.deepEqual(first.parts.map(part => part.number), [1, 2])
  assert.ok(!first.complete && first.partSize < video.length, 'Fixture spans multiple parts.')
  const firstUrl = partUrl(first.parts[0])
  const preflight = await request(firstUrl, {
    method: 'OPTIONS',
    headers: { Origin: app, 'Access-Control-Request-Method': 'PUT' },
  })
  assert.ok(preflight.ok, 'Allow browser preflight for direct upload')
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), app, 'Allow only the local frontend origin')
  assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /\bPUT\b/)
  await preflight.body?.cancel()

  const firstBytes = video.subarray(0, first.partSize)
  const wrongLength = await putPart(firstUrl, firstBytes.subarray(0, -1))
  assert.equal(wrongLength.status, 403, 'Reject incorrect signed upload length')
  await wrongLength.body?.cancel()
  const tampered = new URL(firstUrl)
  tampered.searchParams.set('partNumber', '2')
  const wrongPart = await putPart(tampered, firstBytes)
  assert.equal(wrongPart.status, 403, 'Reject a tampered signed part number')
  await wrongPart.body?.cancel()
  const sent = await putPart(firstUrl, firstBytes)
  assert.ok(sent.ok, 'Upload the first part')
  assert.equal(sent.headers.get('Access-Control-Allow-Origin'), app)
  await sent.body?.cancel()
  await expect(post(owner.call, `${recording}/finish`), 409, 'Reject completion of a partial upload')

  const retry = await expect(post(owner.call, `${recording}/upload`), 200, 'Resume multipart upload')
  assert.equal(retry.partSize, first.partSize)
  assert.deepEqual(retry.parts.map(part => part.number), [2], 'Reuse the valid first part')
  const last = await putPart(partUrl(retry.parts[0]), video.subarray(first.partSize))
  assert.ok(last.ok, 'Upload the remaining part')
  await last.body?.cancel()
  const uploaded = await expect(post(owner.call, `${recording}/upload`), 200, 'Retry after every part reached storage')
  assert.equal(uploaded.complete, true)
  assert.deepEqual(uploaded.parts, [])

  await expect(post(member.call, `${recording}/finish`), 404, 'Only the uploader can finish')
  await expect(post(owner.call, `${recording}/finish`), 204, 'Finish a valid multipart upload')
  await expect(post(owner.call, `${recording}/finish`), 204, 'Retry finish without duplicating the recording')
  assert.equal((await usage()).used_bytes, video.length, 'Completion preserves recorded storage usage')
  const ready = await expect(member.call(`${base}/recordings`), 200, 'List ready recordings for a member')
  assert.deepEqual(ready.map(entry => [entry.id, entry.status]), [[id, 'ready']])
  await expect(post(guest, view, privateTarget), 404, 'Reject anonymous workspace playback')
  await expect(post(outsider.call, view, privateTarget), 404, 'Reject cross-workspace playback')
  await expectPlayback(member.call, view, privateTarget, title, transcript, video)
  await expect(post(member.call, `${recording}/share`), 404, 'Members cannot share another member’s recording')

  const activity = async () => (await db.query(
    'SELECT first_shared_at, first_guest_played_at FROM recordings WHERE id = $1', [id],
  )).rows[0]
  const firstLink = await expect(post(owner.call, `${recording}/share`), 200, 'Create guest viewing link')
  const linkCreated = await activity()
  assert.ok(linkCreated.first_shared_at instanceof Date)
  const link = await expect(post(owner.call, `${recording}/share`), 200, 'Replace guest viewing link')
  assert.notEqual(link, firstLink)
  await expectPlayback(guest, view, { token: link }, title, transcript, video)
  const playing = `${view}/played`
  await expect(post(guest, playing, { token: firstLink }), 204, 'Ignore a replaced link playback signal')
  await expect(post(owner.call, playing, { token: link }), 204, 'Ignore signed-in uploader playback')
  assert.deepEqual(await activity(), linkCreated, 'Link replacement and playback authorization do not count as guest playback')
  await expect(post(guest, playing, { token: link }), 204, 'Record first guest playback')
  const firstPlayback = await activity()
  assert.ok(firstPlayback.first_guest_played_at instanceof Date)
  await expect(post(guest, playing, { token: link }), 204, 'Retry guest playback signal')
  assert.deepEqual(await activity(), firstPlayback, 'Repeated signals preserve the original timestamp')

  const reportSql = await readFile(new URL('../railway/pilot-report.sql', import.meta.url), 'utf8')
  const pilotRow = async () => (await db.query(reportSql)).rows.find(row => row.workspace_id === workspace)
  assert.deepEqual(await pilotRow(), {
    workspace_id: workspace,
    first_guest_played_at: firstPlayback.first_guest_played_at,
    next_recording_shared_within_7_days_at: null,
  })
  const shortVideo = video.subarray(0, video.length - 8 * mib)
  const { id: nextId } = await expect(post(owner.call, `${base}/recordings`, {
    ...metadata, title: 'Follow-up recording', byteSize: shortVideo.length,
  }), 201, 'Reserve a second recording')
  const followUp = `/api/recordings/${nextId}`
  const plan = await expect(post(owner.call, `${followUp}/upload`), 200, 'Request follow-up upload')
  const uploadedFollowUp = await putPart(partUrl(plan.parts[0]), shortVideo)
  assert.ok(uploadedFollowUp.ok, 'Upload follow-up recording')
  await uploadedFollowUp.body?.cancel()
  await expect(post(owner.call, `${followUp}/finish`), 204, 'Finish follow-up recording')
  await expect(post(owner.call, `${followUp}/share`), 200, 'Share a distinct second recording')
  assert.ok((await pilotRow()).next_recording_shared_within_7_days_at instanceof Date)
  await expect(owner.call(followUp, { method: 'DELETE' }), 204, 'Delete follow-up recording')

  await expect(owner.call(`${base}/members/${member.id}`, { method: 'DELETE' }), 204, 'Remove workspace member')
  await expect(member.call(`${base}/recordings`), 404, 'Removed member loses recording listing')
  await expect(post(member.call, view, privateTarget), 404, 'Removed member cannot get a new playback URL')
  await expectPlayback(owner.call, view, privateTarget, title, transcript, video)
  await expect(owner.call(`${recording}/share`, { method: 'DELETE' }), 204, 'Revoke guest viewing link')
  await expect(post(guest, view, { token: link }), 404, 'Revoked guest link no longer resolves')
  await expect(outsider.call(recording, { method: 'DELETE' }), 404, 'Reject cross-workspace removal')
  await expect(owner.call(recording, { method: 'DELETE' }), 204, 'Delete recording')
  assert.deepEqual(await expect(owner.call(`${base}/recordings`), 200, 'List after deletion'), [])
  await expect(post(owner.call, view, privateTarget), 404, 'Deleted recording cannot authorize new playback')
  assert.equal((await usage()).used_bytes, video.length + shortVideo.length, 'Keep discarded space reserved until cleanup')
  await expect(post(owner.call, '/api/auth/sign-out'), 200, 'Sign out')
  await expect(owner.call('/api/workspaces'), 401, 'Signed-out cookie no longer authorizes the API')
}

// Run this script inside the shared heavy-build slot on the local Mac.
const folder = await mkdtemp(join(tmpdir(), 'arrowclip-hosted-smoke-'))
try {
  const path = join(folder, 'smoke.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=12',
    '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path,
  ])
  // An MP4 free box spans a second part while keeping the sample short and playable.
  const padding = Buffer.alloc(8 * mib)
  padding.writeUInt32BE(padding.length)
  padding.write('free', 4, 'ascii')
  await smoke(Buffer.concat([await readFile(path), padding]))
  console.log('PASS: Arrowclip sign-in, invites, multipart resume, private playback, pilot activity, guest revocation, deletion, and storage usage.')
} finally {
  await db.end()
  await rm(folder, { recursive: true, force: true })
}
