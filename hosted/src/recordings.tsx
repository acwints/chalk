import { useEffect, useRef, useState } from 'react'
import {
  api, linkFor, loadRecording, maxTranscriptLength, maxVideoBytes, post, uploadVideo,
  type Recording, type ViewerData, type Workspace,
} from './api'
import { CopyLink, ErrorMessage, Player, useAction } from './ui'

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const mimeTypes = new Map([['mp4', 'video/mp4'], ['webm', 'video/webm']])
const storageNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const mib = 1024 ** 2
const gib = 1024 ** 3

type StorageUsage = { used_bytes: number; limit_bytes: number }

function formatStorage(bytes: number) {
  return bytes >= gib
    ? `${storageNumber.format(bytes / gib)} GiB`
    : `${storageNumber.format(bytes / mib)} MiB`
}

async function finishUpload(id: string) {
  await post<void>(`/recordings/${id}/finish`)
}

async function deleteRecording(id: string) {
  await api<void>(`/recordings/${id}`, { method: 'DELETE' })
}

function UploadForm({ workspaceId, onDone }: { workspaceId: string; onDone: () => void }) {
  const action = useAction()
  const [draftId, setDraftId] = useState<string>()
  const [progress, setProgress] = useState<number>()
  const draft = useRef<{ id: string; file: File; uploaded: boolean }>(null)

  return <form className="surface upload-form stack" onSubmit={event => {
    event.preventDefault()
    const inputs = new FormData(event.currentTarget)
    void action.run(async () => {
      if (!draft.current) {
        const file = inputs.get('video')
        const transcript = inputs.get('transcript')
        const title = String(inputs.get('title')).trim()
        if (!title) throw new Error('Enter a title for this recording.')
        if (!(file instanceof File) || !file.size) throw new Error('Choose an MP4 or WebM recording.')
        const type = mimeTypes.get(file.name.toLowerCase().split('.').pop() ?? '')
        if (!type || file.size > maxVideoBytes) throw new Error('Choose an MP4 or WebM file up to 250 MiB.')
        if (transcript instanceof File && transcript.size > maxTranscriptLength * 4) {
          throw new Error('Choose a transcript with at most 200,000 characters.')
        }
        const text = transcript instanceof File && transcript.size ? (await transcript.text()).trim() : ''
        if ([...text].length > maxTranscriptLength || text.includes('\u0000')) {
          throw new Error('Choose a UTF-8 transcript with at most 200,000 characters.')
        }
        const { id } = await post<{ id: string }>(`/workspaces/${workspaceId}/recordings`, {
          title, transcript: text || null, contentType: type, byteSize: file.size,
        })
        draft.current = { id, file, uploaded: false }
        setDraftId(id)
      }

      const { id, file } = draft.current
      if (!draft.current.uploaded) {
        try {
          await uploadVideo(id, file, setProgress)
        } catch (failure) {
          throw new Error(failure instanceof Error
            ? `${failure.message} Retry to continue uploading this file.`
            : 'Upload interrupted. Retry to continue uploading this file.')
        }
        draft.current.uploaded = true
      }
      await finishUpload(id)
      onDone()
    })
  }}>
    <h2>Upload recording</h2>
    <label>Title<input name="title" required maxLength={200} readOnly={!!draftId} /></label>
    <label>Video <small>MP4 or WebM, up to 250 MiB</small>
      <input type="file" name="video" accept=".mp4,.webm" required disabled={action.busy || !!draftId} />
    </label>
    <label>Transcript <small>Optional TXT file</small>
      <input type="file" name="transcript" accept=".txt,text/plain" disabled={action.busy || !!draftId} />
    </label>
    {progress !== undefined && <progress value={progress} max={100} aria-label="Upload progress" />}
    <ErrorMessage>{action.error}</ErrorMessage>
    <div className="row">
      <button className="primary" disabled={action.busy}>{action.busy ? 'Uploading…' : draftId ? 'Retry upload' : 'Upload'}</button>
      <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
        if (draft.current) await deleteRecording(draft.current.id)
        onDone()
      })}>{draftId ? 'Discard upload' : 'Cancel'}</button>
    </div>
  </form>
}

function RecordingDetail({ recording, canManage, close }: {
  recording: Recording
  canManage: boolean
  close: () => void
}) {
  const [media, setMedia] = useState<ViewerData>()
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [shared, setShared] = useState(recording.has_share_link)
  const [shareUrl, setShareUrl] = useState('')
  const [shareOpen, setShareOpen] = useState(false)
  const action = useAction()

  useEffect(() => {
    const request = new AbortController()
    setLoadError('')
    loadRecording({ recordingId: recording.id }, request.signal).then(setMedia).catch(failure => {
      if (request.signal.aborted) return
      setMedia(undefined)
      setLoadError(failure.message)
    })
    return () => request.abort()
  }, [recording.id, attempt])

  const reload = () => setAttempt(current => current + 1)
  return <section className="recording-detail stack">
    <button type="button" className="back" onClick={close}>← Recordings</button>
    <div className="section-title">
      <h1>{recording.title}</h1>
      {canManage && <div className="row">
        <button type="button" aria-expanded={shareOpen} onClick={() => setShareOpen(current => !current)}>Share</button>
        <button className="danger" type="button" disabled={action.busy} onClick={() => {
          if (!window.confirm(`Delete “${recording.title}” from this workspace?`)) return
          void action.run(async () => {
            await deleteRecording(recording.id)
            close()
          })
        }}>Delete</button>
      </div>}
    </div>
    {shareOpen && <section className="surface stack">
      <h2>External link</h2>
      <p>{shared ? 'Anyone with the link can watch and read the included transcript.' :
        'A link lets anyone who has it watch and read the included transcript.'}</p>
      <div className="row">
        <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
          const token = await post<string>(`/recordings/${recording.id}/share`)
          setShareUrl(linkFor('watch', token))
          setShared(true)
        })}>{shared ? 'Replace link' : 'Create link'}</button>
        {shared && <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
          await api<void>(`/recordings/${recording.id}/share`, { method: 'DELETE' })
          setShareUrl('')
          setShared(false)
        })}>Revoke link</button>}
      </div>
      {shareUrl && <CopyLink key={shareUrl} url={shareUrl} />}
    </section>}
    <ErrorMessage>{action.error}</ErrorMessage>
    {loadError ? <div className="row">
      <ErrorMessage>{loadError}</ErrorMessage>
      <button type="button" onClick={reload}>Retry</button>
    </div> : media ? <Player videoUrl={media.videoUrl} transcript={media.transcript} refresh={reload} /> :
      <p role="status">Loading video…</p>}
  </section>
}

export function Library({ workspace, userId }: { workspace: Workspace; userId: string }) {
  const [recordings, setRecordings] = useState<Recording[]>()
  const [usage, setUsage] = useState<StorageUsage>()
  const [open, setOpen] = useState<Recording>()
  const [showUpload, setShowUpload] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const action = useAction()

  const reload = () => setAttempt(current => current + 1)
  useEffect(() => {
    const request = new AbortController()
    setError('')
    const scope = `/workspaces/${workspace.id}`
    api<Recording[]>(`${scope}/recordings`, { signal: request.signal }).then(rows => {
      if (!request.signal.aborted) setRecordings(rows)
    }).catch(failure => {
      if (!request.signal.aborted) setError(failure.message)
    })
    api<StorageUsage>(`${scope}/storage`, { signal: request.signal }).then(data => {
      if (!request.signal.aborted) setUsage(data)
    }).catch(() => {
      if (!request.signal.aborted) setUsage(undefined)
    })
    return () => request.abort()
  }, [workspace.id, attempt])

  const canManage = (recording: Recording) => workspace.role === 'owner' || recording.created_by === userId
  if (open) return <RecordingDetail key={open.id} recording={open} canManage={canManage(open)} close={() => {
    setOpen(undefined)
    reload()
  }} />
  return <section className="library stack">
    <div className="section-title">
      <h1>Recordings</h1>
      {!showUpload && <button className="primary" type="button" onClick={() => setShowUpload(true)}>Upload recording</button>}
    </div>
    {usage && <div className="workspace-storage">
      <div className="row">
        <span>Storage</span>
        <span>{formatStorage(usage.used_bytes)} of {formatStorage(usage.limit_bytes)}</span>
      </div>
      <progress value={usage.used_bytes} max={usage.limit_bytes} aria-label="Workspace storage used" />
    </div>}
    {showUpload && <UploadForm workspaceId={workspace.id} onDone={() => {
      setShowUpload(false)
      reload()
    }} />}
    <ErrorMessage>{action.error}</ErrorMessage>
    {error ? <div className="row">
      <ErrorMessage>{error}</ErrorMessage>
      <button type="button" onClick={reload}>Retry</button>
    </div> : !recordings ? <p role="status">Loading recordings…</p> : recordings.length === 0 ?
      <p className="empty">No recordings yet.</p> :
      <ul className="recording-list">
        {recordings.map(recording => <li key={recording.id}>
          {recording.status === 'ready' ?
            <button type="button" className="recording-row" disabled={showUpload} onClick={() => setOpen(recording)}>
              <span className="recording-title">{recording.title}</span>
              <span className="recording-meta">{day.format(new Date(recording.created_at))}</span>
              <span className="recording-meta">{(recording.byte_size / 1024 / 1024).toFixed(1)} MiB</span>
            </button> :
            <div className="recording-row pending">
              <div><span className="recording-title">{recording.title}</span><small>Upload incomplete</small></div>
              <div className="row">
                {recording.created_by === userId && <button type="button" disabled={action.busy}
                  onClick={() => void action.run(async () => {
                    await finishUpload(recording.id)
                    reload()
                  })}>Finish upload</button>}
                {canManage(recording) && <button type="button" disabled={action.busy} onClick={() => {
                  if (!window.confirm(`Discard upload for “${recording.title}”?`)) return
                  void action.run(async () => {
                    await deleteRecording(recording.id)
                    reload()
                  })
                }}>Discard</button>}
              </div>
            </div>}
        </li>)}
      </ul>}
  </section>
}
