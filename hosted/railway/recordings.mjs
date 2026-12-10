import { createHash, randomBytes } from 'node:crypto'
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand,
  ListPartsCommand, UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'

const maxVideoBytes = 250 * 1024 * 1024
const partSize = 8 * 1024 * 1024
const linkLifetime = 10 * 60
const videoTypes = ['video/mp4', 'video/webm']
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const tokenPattern = /^[0-9a-f]{64}$/

const error = (status, message) => new HTTPException(status, { message })
const missingRecording = () => error(404, 'Recording unavailable.')
const digest = token => createHash('sha256').update(token).digest()
const partBytes = (byteSize, number) => Math.min(partSize, byteSize - (number - 1) * partSize)
const objectParams = (storage, recording) => ({
  Bucket: storage.bucket,
  Key: `${recording.workspace_id}/${recording.id}/video`,
})

async function readJson(c) {
  try { return await c.req.json() } catch { throw error(400, 'Enter valid recording details.') }
}

function paramId(c, name) {
  const value = c.req.param(name)
  if (!uuid.test(value)) throw error(404, 'Resource unavailable.')
  return value
}

async function transaction(pool, work) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (failure) {
    await db.query('ROLLBACK').catch(() => {})
    throw failure
  } finally {
    db.release()
  }
}

async function workspaceQuota(db, id, userId, lock = '') {
  const { rows: [workspace] } = await db.query(
    `SELECT w.storage_limit_bytes
     FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
     WHERE w.id = $1 AND m.user_id = $2 ${lock}`, [id, userId],
  )
  if (!workspace) throw error(404, 'Workspace unavailable.')
  return Number(workspace.storage_limit_bytes)
}

async function bytesUsed(db, id) {
  const { rows: [usage] } = await db.query(
    'SELECT coalesce(sum(byte_size), 0) AS used FROM recordings WHERE workspace_id = $1', [id],
  )
  return Number(usage.used)
}

async function managedRecording(db, id, actor, uploaderOnly = false) {
  const { rows: [recording] } = await db.query(
    `SELECT r.*, r.created_at <= now() - interval '24 hours' AS upload_expired
     FROM recordings r JOIN workspace_members m ON m.workspace_id = r.workspace_id
     WHERE r.id = $1 AND m.user_id = $2
       AND (r.created_by = $2 OR (NOT $3::boolean AND m.role = 'owner'))
     FOR UPDATE OF r FOR KEY SHARE OF m`, [id, actor, uploaderOnly],
  )
  if (!recording) throw missingRecording()
  return recording
}

function checkPending(recording) {
  if (recording.discarded_at) throw missingRecording()
  if (recording.status === 'pending' && recording.upload_expired) {
    throw error(409, 'This upload has expired. Start a new upload.')
  }
}

async function send(storage, command, ignored = []) {
  try {
    return await storage.client.send(command, { abortSignal: AbortSignal.timeout(25_000) })
  } catch (failure) {
    if (ignored.includes(failure.name)) return null
    if (failure.name === 'InvalidPart') {
      throw error(409, 'Upload parts changed. Retry to resume uploading.')
    }
    console.error('Recording storage:', command.constructor.name, failure.name)
    throw error(503, 'Video storage is temporarily unavailable. Try again.')
  }
}

async function verifiedObject(storage, recording) {
  const head = await send(storage, new HeadObjectCommand(objectParams(storage, recording)), ['NotFound', 'NoSuchKey'])
  if (!head) return false
  if (head.ContentLength !== recording.byte_size || head.ContentType !== recording.content_type) {
    throw error(409, 'The stored file does not match the upload. Discard it and start a new upload.')
  }
  return true
}

async function openUploads(storage, object) {
  const uploads = []
  let keyMarker
  let idMarker
  do {
    const response = await send(storage, new ListMultipartUploadsCommand({
      Bucket: object.Bucket, Prefix: object.Key, KeyMarker: keyMarker, UploadIdMarker: idMarker,
    }))
    uploads.push(...(response.Uploads ?? []).filter(upload => upload.Key === object.Key && upload.UploadId))
    if (!response.IsTruncated) return uploads
    keyMarker = response.NextKeyMarker
    idMarker = response.NextUploadIdMarker
    if (!keyMarker) throw error(503, 'Video storage is temporarily unavailable. Try again.')
  } while (true)
}

async function existingParts(storage, object, uploadId) {
  if (!uploadId) return null
  const parts = await send(storage, new ListPartsCommand({ ...object, UploadId: uploadId }), ['NoSuchUpload'])
  if (parts?.IsTruncated) throw error(409, 'This upload has too many parts. Start a new upload.')
  return parts ? parts.Parts ?? [] : null
}

async function uploadPlan(db, storage, recording) {
  if (recording.status === 'ready' || await verifiedObject(storage, recording)) {
    return { complete: true, partSize, parts: [] }
  }
  const object = objectParams(storage, recording)
  let uploadId = recording.upload_id
  let parts = await existingParts(storage, object, uploadId)
  if (!parts) {
    // Recover an upload created before a failed response or database commit.
    const [existing, ...orphaned] = await openUploads(storage, object)
    for (const orphan of orphaned) {
      await send(storage, new AbortMultipartUploadCommand({ ...object, UploadId: orphan.UploadId }), ['NoSuchUpload'])
    }
    if (existing) {
      uploadId = existing.UploadId
      parts = await existingParts(storage, object, uploadId)
    }
    if (!parts) {
      const created = await send(storage, new CreateMultipartUploadCommand({
        ...object, ContentType: recording.content_type, CacheControl: 'private, no-store',
      }))
      uploadId = created.UploadId
      if (!uploadId) throw error(503, 'Could not start the upload. Try again.')
      parts = []
    }
    await db.query('UPDATE recordings SET upload_id = $1 WHERE id = $2', [uploadId, recording.id])
  }
  const uploaded = new Map(parts.map(part => [part.PartNumber, part]))
  const missing = Array.from({ length: Math.ceil(recording.byte_size / partSize) }, (_, i) => i + 1)
    .filter(number => !uploaded.get(number)?.ETag || uploaded.get(number).Size !== partBytes(recording.byte_size, number))
  const plans = await Promise.all(missing.map(async number => ({
    number,
    url: await getSignedUrl(storage.client, new UploadPartCommand({
      ...object, UploadId: uploadId, PartNumber: number, ContentLength: partBytes(recording.byte_size, number),
    }), { expiresIn: linkLifetime, signableHeaders: new Set(['content-length']) }),
  })))
  return { complete: plans.length === 0, partSize, parts: plans }
}

async function finishRecording(db, storage, recording) {
  if (recording.status === 'ready') return
  if (!await verifiedObject(storage, recording)) {
    const object = objectParams(storage, recording)
    const parts = await existingParts(storage, object, recording.upload_id)
    if (!parts || parts.length !== Math.ceil(recording.byte_size / partSize)
      || parts.some((part, i) => part.PartNumber !== i + 1 || !part.ETag
        || part.Size !== partBytes(recording.byte_size, i + 1))) {
      throw error(409, 'This upload is incomplete. Retry to continue uploading.')
    }
    await send(storage, new CompleteMultipartUploadCommand({
      ...object, UploadId: recording.upload_id,
      MultipartUpload: { Parts: parts.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })) },
    }))
    if (!await verifiedObject(storage, recording)) throw error(503, 'Could not verify the uploaded video. Try again.')
  }
  await db.query("UPDATE recordings SET upload_id = NULL, status = 'ready' WHERE id = $1", [recording.id])
}

export function recordingRoutes(app, { pool, requireUser, auth, storage }) {
  app.get('/api/workspaces/:workspaceId/recordings', requireUser, async c => {
    const id = paramId(c, 'workspaceId')
    const actor = c.get('user').id
    await workspaceQuota(pool, id, actor)
    const { rows } = await pool.query(
      `SELECT r.id, r.workspace_id, r.created_by, r.title, r.status, r.created_at, r.byte_size, r.content_type,
              r.share_token_hash IS NOT NULL AS has_share_link
       FROM recordings r JOIN workspace_members m ON m.workspace_id = r.workspace_id
       WHERE r.workspace_id = $1 AND m.user_id = $2 AND r.discarded_at IS NULL
         AND (r.status = 'ready' OR m.role = 'owner' OR r.created_by = $2)
       ORDER BY r.created_at DESC`, [id, actor],
    )
    return c.json(rows)
  })

  app.get('/api/workspaces/:workspaceId/storage', requireUser, async c => {
    const id = paramId(c, 'workspaceId')
    const { rows: [usage] } = await pool.query(
      `SELECT w.storage_limit_bytes AS limit_bytes,
              (SELECT coalesce(sum(r.byte_size), 0) FROM recordings r WHERE r.workspace_id = w.id) AS used_bytes
       FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
       WHERE w.id = $1 AND m.user_id = $2`, [id, c.get('user').id],
    )
    if (!usage) throw error(404, 'Workspace unavailable.')
    return c.json({ used_bytes: Number(usage.used_bytes), limit_bytes: Number(usage.limit_bytes) })
  })

  app.post('/api/workspaces/:workspaceId/recordings', requireUser, bodyLimit({ maxSize: 1_250_000 }), async c => {
    const id = paramId(c, 'workspaceId')
    const actor = c.get('user').id
    const data = await readJson(c)
    const title = typeof data?.title === 'string' ? data.title.trim() : ''
    const { transcript, contentType, byteSize } = data ?? {}
    if (!title || [...title].length > 200 || title.includes('\u0000')) {
      throw error(400, 'Enter a recording title of 1 to 200 characters.')
    }
    if (transcript != null && (typeof transcript !== 'string' || [...transcript].length > 200_000 || transcript.includes('\u0000'))) {
      throw error(400, 'Use a UTF-8 transcript with at most 200,000 characters.')
    }
    if (!videoTypes.includes(contentType) || !Number.isInteger(byteSize) || byteSize < 1 || byteSize > maxVideoBytes) {
      throw error(400, 'Choose an MP4 or WebM video up to 250 MiB.')
    }
    const recordingId = await transaction(pool, async db => {
      const limit = await workspaceQuota(db, id, actor, 'FOR NO KEY UPDATE OF w FOR KEY SHARE OF m')
      const used = await bytesUsed(db, id)
      if (used + byteSize > limit) throw error(409, 'There is not enough free workspace storage for this upload.')
      const { rows: [recording] } = await db.query(
        `INSERT INTO recordings (workspace_id, created_by, title, transcript, content_type, byte_size)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [id, actor, title, transcript?.trim() || null, contentType, byteSize],
      )
      return recording.id
    })
    return c.json({ id: recordingId }, 201)
  })

  app.post('/api/recordings/:id/upload', requireUser, async c => {
    const plan = await transaction(pool, async db => {
      const recording = await managedRecording(db, paramId(c, 'id'), c.get('user').id, true)
      checkPending(recording)
      return uploadPlan(db, storage, recording)
    })
    return c.json(plan)
  })

  app.post('/api/recordings/:id/finish', requireUser, async c => {
    await transaction(pool, async db => {
      const recording = await managedRecording(db, paramId(c, 'id'), c.get('user').id, true)
      checkPending(recording)
      await finishRecording(db, storage, recording)
    })
    return c.body(null, 204)
  })

  app.delete('/api/recordings/:id', requireUser, async c => {
    await transaction(pool, async db => {
      const recording = await managedRecording(db, paramId(c, 'id'), c.get('user').id)
      await db.query(
        'UPDATE recordings SET discarded_at = now(), share_token_hash = NULL WHERE id = $1 AND discarded_at IS NULL',
        [recording.id],
      )
    })
    return c.body(null, 204)
  })

  app.post('/api/recordings/:id/share', requireUser, async c => {
    const token = randomBytes(32).toString('hex')
    await transaction(pool, async db => {
      const recording = await managedRecording(db, paramId(c, 'id'), c.get('user').id)
      if (recording.discarded_at || recording.status !== 'ready') throw missingRecording()
      await db.query(
        'UPDATE recordings SET share_token_hash = $1, first_shared_at = coalesce(first_shared_at, now()) WHERE id = $2',
        [digest(token), recording.id],
      )
    })
    return c.json(token)
  })

  app.delete('/api/recordings/:id/share', requireUser, async c => {
    await transaction(pool, async db => {
      const recording = await managedRecording(db, paramId(c, 'id'), c.get('user').id)
      if (recording.discarded_at) throw missingRecording()
      await db.query('UPDATE recordings SET share_token_hash = NULL WHERE id = $1', [recording.id])
    })
    return c.body(null, 204)
  })

  app.post('/api/view-recording', bodyLimit({ maxSize: 512 }), async c => {
    const target = await readJson(c)
    const token = typeof target?.token === 'string' && tokenPattern.test(target.token) ? target.token : null
    const id = typeof target?.recordingId === 'string' && uuid.test(target.recordingId) ? target.recordingId : null
    const session = !token && id ? await auth.api.getSession({ headers: c.req.raw.headers }) : null
    if (!token && !session?.user?.emailVerified) throw missingRecording()
    const viewer = await transaction(pool, async db => {
      const filter = token ? 'r.share_token_hash = $1' : `r.id = $1 AND EXISTS (
        SELECT 1 FROM workspace_members m WHERE m.workspace_id = r.workspace_id AND m.user_id = $2 FOR KEY SHARE
      )`
      const { rows: [recording] } = await db.query(
        `SELECT r.id, r.workspace_id, r.title, r.transcript FROM recordings r
         WHERE ${filter} AND r.status = 'ready' AND r.discarded_at IS NULL FOR SHARE OF r`,
        token ? [digest(token)] : [id, session.user.id],
      )
      if (!recording) throw missingRecording()
      const videoUrl = await getSignedUrl(storage.client, new GetObjectCommand(objectParams(storage, recording)),
        { expiresIn: linkLifetime })
      return { title: recording.title, transcript: recording.transcript, videoUrl }
    })
    c.header('Cache-Control', 'no-store')
    return c.json(viewer)
  })

  app.post('/api/view-recording/played', bodyLimit({ maxSize: 512 }), async c => {
    const target = await readJson(c)
    if (typeof target?.token !== 'string' || !tokenPattern.test(target.token)) throw missingRecording()
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    await pool.query(
      `UPDATE recordings SET first_guest_played_at = now()
       WHERE share_token_hash = $1 AND status = 'ready' AND discarded_at IS NULL
         AND first_guest_played_at IS NULL
         AND ($2::text IS NULL OR created_by IS DISTINCT FROM $2)`,
      [digest(target.token), session?.user?.id ?? null],
    )
    return c.body(null, 204)
  })
}

export async function cleanupRecordings({ pool, storage }) {
  const attempted = []
  let removed = 0
  let failed = 0
  for (let i = 0; i < 50; i++) {
    const result = await transaction(pool, async db => {
      const { rows: [recording] } = await db.query(
        `SELECT id, workspace_id FROM recordings
         WHERE (discarded_at <= now() - interval '1 hour'
               OR (status = 'pending' AND created_at <= now() - interval '72 hours'))
           AND id <> ALL($1::uuid[])
         ORDER BY coalesce(discarded_at, created_at), id LIMIT 1 FOR UPDATE SKIP LOCKED`, [attempted],
      )
      if (!recording) return null
      attempted.push(recording.id)
      try {
        const object = objectParams(storage, recording)
        for (const upload of await openUploads(storage, object)) {
          await send(storage, new AbortMultipartUploadCommand({ ...object, UploadId: upload.UploadId }), ['NoSuchUpload'])
        }
        await send(storage, new DeleteObjectCommand(object))
      } catch {
        return false
      }
      await db.query('DELETE FROM recordings WHERE id = $1', [recording.id])
      return true
    })
    if (result === null) break
    if (result) removed++
    else failed++
  }
  return { removed, failed }
}
