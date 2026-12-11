import { useEffect, useRef, useState } from 'react'
import {
  api, linkFor, loadRecording, maxTranscriptLength, maxVideoBytes, post, uploadVideo,
  type Recording, type ViewerData, type Workspace,
} from './api'
import { CopyLink, ErrorMessage, Player, PlayerLoading, useAction } from './ui'

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const mimeTypes = new Map([['mp4', 'video/mp4'], ['webm', 'video/webm']])
const storageNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const mib = 1024 ** 2
const gib = 1024 ** 3

type StorageUsage = { used_bytes: number; limit_bytes: number }
type RecordingPreview = Pick<Recording, 'id' | 'title' | 'created_by' | 'has_share_link'>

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

function UploadForm({ workspaceId, onDone }: {
  workspaceId: string
  onDone: (uploaded?: Pick<Recording, 'id' | 'title'>) => void
}) {
  const action = useAction()
  const [title, setTitle] = useState('')
  const [hasDraft, setHasDraft] = useState(false)
  const [progress, setProgress] = useState<number>()
  const draft = useRef<{ id: string; title: string; file: File; uploaded: boolean }>(null)

  return <form className="surface upload-form stack" onSubmit={event => {
    event.preventDefault()
    const inputs = new FormData(event.currentTarget)
    void action.run(async () => {
      if (!draft.current) {
        const file = inputs.get('video')
        const transcript = inputs.get('transcript')
        const recordingTitle = title.trim()
        if (!recordingTitle) throw new Error('Enter a title for this recording.')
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
          title: recordingTitle, transcript: text || null, contentType: type, byteSize: file.size,
        })
        draft.current = { id, title: recordingTitle, file, uploaded: false }
        setHasDraft(true)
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
      onDone({ id, title: draft.current.title })
    })
  }}>
    <h2>Upload Recording</h2>
    <label>Video <small>MP4 or WebM, up to 250 MiB</small>
      <input type="file" name="video" accept=".mp4,.webm" required disabled={action.busy || hasDraft}
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (file && !title.trim()) setTitle(file.name.replace(/\.(mp4|webm)$/i, '').slice(0, 200))
        }} />
    </label>
    <label>Title
      <input required maxLength={200} readOnly={action.busy || hasDraft} value={title} onChange={event => setTitle(event.currentTarget.value)} />
    </label>
    <label>Transcript <small>Optional TXT file</small>
      <input type="file" name="transcript" accept=".txt,text/plain" disabled={action.busy || hasDraft} />
    </label>
    {progress !== undefined && <progress value={progress} max={100} aria-label="Upload progress" />}
    <ErrorMessage>{action.error}</ErrorMessage>
    <div className="row">
      <button className="primary" disabled={action.busy}>{action.busy ? 'Uploading…' : hasDraft ? 'Retry Upload' : 'Upload'}</button>
      <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
        if (draft.current) await deleteRecording(draft.current.id)
        onDone()
      })}>{hasDraft ? 'Discard Upload' : 'Cancel'}</button>
    </div>
  </form>
}

function RecordingDetail({ recording, canManage, close }: {
  recording: RecordingPreview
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
    loadRecording({ recordingId: recording.id }, request.signal).then(data => {
      if (!request.signal.aborted) setMedia(data)
    }).catch(failure => {
      if (request.signal.aborted) return
      setMedia(undefined)
      setLoadError(failure.message)
    })
    return () => request.abort()
  }, [recording.id, attempt])

  const reload = () => setAttempt(current => current + 1)
  return <section className="recording-detail stack">
    <button type="button" className="back text-button" onClick={close}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14" /></svg>
      Recordings
    </button>
    <div className="section-title">
      <h1>{recording.title}</h1>
      {canManage && <div className="row">
        <button className="primary" type="button" aria-expanded={shareOpen} aria-controls="share-panel"
          onClick={() => setShareOpen(current => !current)}>Share</button>
        <button className="text-button danger" type="button" disabled={action.busy} onClick={() => {
          if (!window.confirm(`Delete “${recording.title}” from this workspace?`)) return
          void action.run(async () => {
            await deleteRecording(recording.id)
            close()
          })
        }}>Delete</button>
      </div>}
    </div>
    {shareOpen && <section className="surface stack" id="share-panel" aria-labelledby="share-title">
      <h2 id="share-title">Viewing Link</h2>
      <p>Anyone with the link can watch and read any attached transcript.</p>
      {shareUrl && <CopyLink key={shareUrl} url={shareUrl} />}
      <div className="row">
        <button type="button" className={shared ? '' : 'primary'} disabled={action.busy} onClick={() => {
          if (shared && !window.confirm('Replace this link? The previous link will stop working.')) return
          void action.run(async () => {
            const token = await post<string>(`/recordings/${recording.id}/share`)
            setShareUrl(linkFor('watch', token))
            setShared(true)
          })
        }}>{shared ? 'Replace Link' : 'Create Link'}</button>
        {shared && <button className="text-button danger" type="button" disabled={action.busy} onClick={() => {
          if (!window.confirm('Revoke access through this link?')) return
          void action.run(async () => {
            await api<void>(`/recordings/${recording.id}/share`, { method: 'DELETE' })
            setShareUrl('')
            setShared(false)
          })
        }}>Revoke Link</button>}
      </div>
    </section>}
    <ErrorMessage>{action.error}</ErrorMessage>
    {loadError ? <div className="row">
      <ErrorMessage>{loadError}</ErrorMessage>
      <button type="button" onClick={reload}>Try Again</button>
    </div> : media ? <Player videoUrl={media.videoUrl} transcript={media.transcript} refresh={reload} /> :
      <PlayerLoading />}
  </section>
}

export function Library({ workspace, userId }: { workspace: Workspace; userId: string }) {
  const [recordings, setRecordings] = useState<Recording[]>()
  const [usage, setUsage] = useState<StorageUsage>()
  const [open, setOpen] = useState<RecordingPreview>()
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

  const canManage = (recording: RecordingPreview) => workspace.role === 'owner' || recording.created_by === userId
  if (open) return <RecordingDetail key={open.id} recording={open} canManage={canManage(open)} close={() => {
    setOpen(undefined)
    reload()
  }} />
  return <section className="library stack">
    <div className="section-title">
      <h1>Recordings</h1>
      {!showUpload && (error || !!recordings?.length) &&
        <button className="primary" type="button" onClick={() => setShowUpload(true)}>Upload Recording</button>}
    </div>
    {showUpload && <UploadForm workspaceId={workspace.id} onDone={uploaded => {
      setShowUpload(false)
      if (uploaded) setOpen({ ...uploaded, created_by: userId, has_share_link: false })
      else reload()
    }} />}
    <ErrorMessage>{action.error}</ErrorMessage>
    {error ? <div className="row">
      <ErrorMessage>{error}</ErrorMessage>
      <button type="button" onClick={reload}>Try Again</button>
    </div> : !recordings ? <p className="muted" role="status">Loading recordings…</p> : recordings.length === 0 ?
      !showUpload && <div className="empty">
        <p>No recordings yet.</p>
        <button className="primary" type="button" onClick={() => setShowUpload(true)}>Upload Recording</button>
      </div> :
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
                  })}>Finish Upload</button>}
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
    {usage && <div className="workspace-storage">
      <div className="row">
        <span>Storage</span>
        <span>{formatStorage(usage.used_bytes)} of {formatStorage(usage.limit_bytes)}</span>
      </div>
      <progress value={usage.used_bytes} max={usage.limit_bytes} aria-label="Workspace storage used" />
    </div>}
  </section>
}
