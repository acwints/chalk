import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'

const api = 'http://127.0.0.1:55431'
const mailpit = 'http://127.0.0.1:55434'
const videoType = 'video/mp4'
const runId = randomUUID()

for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(new URL(`../${file}`, import.meta.url))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
assert.ok(key, 'Set VITE_SUPABASE_PUBLISHABLE_KEY to the local Supabase publishable key.')
const playback = new URL(process.env.CHALK_SMOKE_API_URL || api)
assert.ok(playback.protocol === 'http:' && playback.hostname === '127.0.0.1', 'Playback smoke testing requires a loopback HTTP URL.')

function request(input, options) {
  const address = input instanceof Request ? input.url : input
  const url = new URL(address)
  assert.ok([api, mailpit, playback.origin].includes(url.origin), 'Smoke test requests must stay on local services.')
  return fetch(input, { ...options, redirect: 'error', signal: options?.signal ?? AbortSignal.timeout(30_000) })
}

function client() {
  return createClient(api, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: request },
  })
}

function value(result, label) {
  if (result.error) {
    const code = result.error.code ?? result.error.status ?? result.error.statusCode
    const detail = /^\w+$/.test(String(code ?? '')) ? ` (${code})` : ''
    throw new Error(`${label} failed${detail}.`)
  }
  return result.data
}

async function denied(result, label, code) {
  const { error } = await result
  assert.ok(error, `${label} should be denied.`)
  if (code) assert.equal(error.code, code, label)
}

async function mail(path) {
  const response = await request(`${mailpit}/api/v1/${path}`)
  assert.equal(response.status, 200, 'Read local Mailpit')
  return response.json()
}

async function signIn(role) {
  const email = `chalk-${role}-${runId}@example.com`
  const session = client()
  value(await session.auth.signInWithOtp({ email }), `Request ${role} code`)

  for (let attempt = 0; attempt < 60; attempt++) {
    const { messages } = await mail('messages')
    const message = messages.find(({ To }) => To?.some(({ Address }) => Address === email))
    if (message) {
      const { HTML } = await mail(`message/${encodeURIComponent(message.ID)}`)
      const token = HTML?.match(/<strong>\s*(\d{6,10})\s*<\/strong>/i)?.[1]
      assert.ok(token, `Mailpit delivered an unexpected ${role} code template.`)
      const data = value(await session.auth.verifyOtp({ email, token, type: 'email' }), `Verify ${role} code`)
      assert.ok(data.session, `Expected a session for ${role}.`)
      return { session, email, userId: data.session.user.id, accessToken: data.session.access_token }
    }
    await delay(250)
  }
  throw new Error(`Mailpit did not receive the ${role} code.`)
}

function bucket(session) {
  return session.storage.from('recordings')
}

async function uploadVideo(accessToken, path, video) {
  const metadata = Object.entries({ bucketName: 'recordings', objectName: path, contentType: videoType, cacheControl: '0' })
    .map(([name, value]) => `${name} ${Buffer.from(value).toString('base64')}`)
    .join(',')
  const response = await request(`${api}/storage/v1/upload/resumable`, {
    method: 'POST',
    headers: {
      apikey: key,
      authorization: `Bearer ${accessToken}`,
      'Tus-Resumable': '1.0.0',
      'Upload-Length': String(video.length),
      'Upload-Metadata': metadata,
      'Content-Type': 'application/offset+octet-stream',
    },
    body: video,
  })
  assert.equal(response.status, 201, 'Start and complete a small resumable upload')
  assert.equal(response.headers.get('Upload-Offset'), String(video.length), 'Uploaded MP4 size')
}

function viewRecording(payload, accessToken) {
  const headers = { apikey: key, 'Content-Type': 'application/json' }
  if (accessToken) headers.authorization = `Bearer ${accessToken}`
  return request(new URL('/functions/v1/view-recording', playback), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
}

async function expectPlayback(view, label, title, transcript, video) {
  assert.equal(view.status, 200, label)
  assert.equal(view.headers.get('Cache-Control'), 'no-store', label)
  const shared = await view.json()
  assert.equal(shared.title, title)
  assert.equal(shared.transcript, transcript)
  assert.ok(typeof shared.videoUrl === 'string' && shared.videoUrl.startsWith('/storage/v1/'), 'Playback URL should be relative.')
  const response = await request(new URL(shared.videoUrl, api), { headers: { Range: 'bytes=0-63' } })
  assert.equal(response.status, 206, 'Signed playback supports byte ranges')
  assert.equal(response.headers.get('Content-Range'), `bytes 0-63/${video.length}`)
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(video.subarray(0, 64)), 'Playback returned the expected MP4 bytes.')
}

async function smoke(video) {
  const owner = await signIn('owner')
  const member = await signIn('member')
  const outsider = await signIn('outsider')
  const anonymous = client()
  const workspace = value(await owner.session.rpc('create_workspace', { p_name: `Chalk smoke ${runId}` }), 'Create workspace')
  const otherWorkspace = value(await outsider.session.rpc('create_workspace', { p_name: `Other ${runId}` }), 'Create separate workspace')
  assert.ok(workspace !== otherWorkspace, 'Expected separate workspaces.')

  const workspaceArg = { p_workspace_id: workspace }
  const workspaceUsage = () => owner.session.rpc('workspace_storage_usage', workspaceArg).single()
  assert.equal(value(await workspaceUsage(), 'Read empty workspace storage').used_bytes, 0)
  const inviteArgs = { ...workspaceArg, p_email: member.email.toUpperCase() }
  const invite = value(await owner.session.rpc('create_workspace_invite', inviteArgs), 'Create invite')
  const inviteArg = { p_token: invite }
  await denied(anonymous.rpc('accept_workspace_invite', inviteArg), 'Anonymous invite acceptance', '42501')
  await denied(outsider.session.rpc('accept_workspace_invite', inviteArg), 'Invite acceptance by another email', '22023')
  assert.equal(value(await member.session.rpc('accept_workspace_invite', inviteArg), 'Accept invite'), workspace)
  await denied(member.session.rpc('accept_workspace_invite', inviteArg), 'Invite reuse', '22023')
  await denied(member.session.rpc('create_workspace_invite', inviteArgs), 'Invite creation by a member', '42501')

  for (const [actor, role] of [[owner, 'owner'], [member, 'member']]) {
    const membership = value(await actor.session.from('workspace_members').select('role').eq('workspace_id', workspace).single(), `Read ${role} role`)
    assert.equal(membership.role, role)
  }
  assert.deepEqual(value(await outsider.session.from('workspaces').select('id').eq('id', workspace), 'Check outsider workspace visibility'), [])

  const title = 'Chalk smoke video'
  const transcript = 'This is the smoke test transcript.'
  const beginArgs = { ...workspaceArg, p_title: title, p_transcript: transcript, p_content_type: videoType, p_byte_size: video.length }
  await denied(outsider.session.rpc('begin_recording', beginArgs), 'Cross-workspace upload reservation', '42501')
  const recording = value(await owner.session.rpc('begin_recording', beginArgs), 'Reserve recording')
  const recordingArg = { p_recording_id: recording }
  const path = `${workspace}/${recording}/video`
  const recordQuery = (session) => session.from('recordings').select('status').eq('id', recording)
  assert.deepEqual(value(await recordQuery(member.session), 'Check pending recording visibility'), [])
  await denied(owner.session.rpc('finish_recording', recordingArg), 'Finalization before upload', '22023')
  await denied(bucket(outsider.session).upload(path, video, { contentType: videoType }), 'Cross-workspace object upload')

  await uploadVideo(owner.accessToken, path, video)
  await denied(member.session.rpc('finish_recording', recordingArg), 'Finalization by a different member', '42501')
  value(await owner.session.rpc('finish_recording', recordingArg), 'Finalize recording')
  assert.equal(value(await workspaceUsage(), 'Read finalized workspace storage').stored_bytes, video.length)
  assert.deepEqual(value(await recordQuery(member.session), 'Read shared workspace recording'), [{ status: 'ready' }])
  assert.deepEqual(value(await recordQuery(outsider.session), 'Check outsider recording visibility'), [])
  await denied(recordQuery(anonymous), 'Anonymous recording metadata access', '42501')

  await denied(bucket(outsider.session).download(path), 'Outsider direct object read')
  await denied(bucket(anonymous).download(path), 'Anonymous direct object read')
  for (const [actor, label] of [
    [owner.session, 'Owner'], [member.session, 'Member'], [outsider.session, 'Outsider'], [anonymous, 'Anonymous'],
  ]) {
    await denied(bucket(actor).createSignedUrl(path, 60), `${label} direct playback signing`)
    const { data, error } = await bucket(actor).createSignedUrls([path], 3600)
    assert.ok(error || data?.every((file) => !file.signedUrl), `${label} bulk playback signing should be denied.`)
  }
  await denied(member.session.rpc('create_recording_link', recordingArg), 'Link creation by a different member', '42501')

  const privateView = { recordingId: recording }
  await expectPlayback(await viewRecording(privateView, member.accessToken), 'Resolve member playback through Edge Function', title, transcript, video)
  assert.equal((await viewRecording(privateView)).status, 404, 'Anonymous workspace playback')
  assert.equal((await viewRecording(privateView, outsider.accessToken)).status, 404, 'Cross-workspace playback')

  const token = value(await owner.session.rpc('create_recording_link', recordingArg), 'Create guest link')
  const tokenArg = { p_token: token }
  await denied(anonymous.rpc('resolve_recording_link', tokenArg), 'Anonymous direct link resolution', '42501')
  await denied(outsider.session.rpc('resolve_recording_link', tokenArg), 'Authenticated direct link resolution', '42501')
  await expectPlayback(await viewRecording({ token }), 'Resolve guest link through Edge Function', title, transcript, video)

  value(await owner.session.rpc('remove_workspace_member', { ...workspaceArg, p_user_id: member.userId }), 'Remove workspace member')
  assert.deepEqual(value(await recordQuery(member.session), 'Check removed member recording visibility'), [])
  assert.equal((await viewRecording(privateView, member.accessToken)).status, 404, 'Removed member should lose workspace playback')
  await expectPlayback(await viewRecording(privateView, owner.accessToken), 'Owner retains workspace playback', title, transcript, video)

  value(await owner.session.rpc('revoke_recording_link', recordingArg), 'Revoke guest link')
  assert.equal((await viewRecording({ token })).status, 404, 'Revoked link should no longer resolve')
  await denied(outsider.session.rpc('delete_recording', recordingArg), 'Cross-workspace removal', '42501')
  value(await owner.session.rpc('delete_recording', recordingArg), 'Delete recording')
  assert.deepEqual(value(await recordQuery(owner.session), 'Check deleted recording'), [])
  assert.equal((await viewRecording(privateView, owner.accessToken)).status, 404, 'Deleted recording cannot authorize playback')
  assert.equal(value(await workspaceUsage(), 'Read storage pending cleanup').reserved_bytes, video.length)
  await denied(bucket(owner.session).download(path), 'Read deleted video')
}

// Fixtures are unique per run. Only the publishable key is needed, so workspace and Auth test rows stay in the local stack.
const folder = await mkdtemp(join(tmpdir(), 'chalk-hosted-smoke-'))
try {
  const path = join(folder, 'smoke.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=12',
    '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path,
  ])
  await smoke(await readFile(path))
  console.log('PASS: local OTP, invites, upload, member and guest playback, member removal, link revocation, deletion, and Storage access isolation.')
} finally {
  await rm(folder, { recursive: true, force: true })
}
