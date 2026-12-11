export const maxVideoBytes = 250 * 1024 * 1024
export const maxTranscriptLength = 200_000

export type User = { id: string; email: string }
export type Workspace = { id: string; name: string; role: 'owner' | 'member' }
export type Recording = {
  id: string
  workspace_id: string
  created_by: string | null
  title: string
  status: 'pending' | 'ready'
  created_at: string
  content_type: 'video/mp4' | 'video/webm'
  byte_size: number
  has_share_link: boolean
}
export type ViewerData = { title: string; transcript: string | null; videoUrl: string }

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    cache: 'no-store',
  })
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(data?.message || data?.error_description || data?.error || 'Could not connect to Arrowclip. Try again.')
  }
  if (data === null && path !== '/auth/get-session') {
    throw new Error('Arrowclip returned an empty response. Try again.')
  }
  return data as T
}

export function post<T>(path: string, payload: unknown = {}) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(payload) })
}

export function linkFor(kind: 'join' | 'watch', token: string) {
  const url = new URL('/app/', window.location.origin)
  url.hash = `${kind}=${token}`
  return url.href
}

export function loadRecording(target: { token: string } | { recordingId: string }, signal: AbortSignal) {
  return api<ViewerData>('/view-recording', { method: 'POST', body: JSON.stringify(target), signal })
}

type UploadPlan = { complete: boolean; partSize: number; parts: { number: number; url: string }[] }

function sendPart(url: string, chunk: Blob, onProgress: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', url)
    request.upload.onprogress = event => onProgress(event.loaded)
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve()
      else reject(new Error('Could not upload video part.'))
    }
    request.onerror = () => reject(new Error('Could not upload video part.'))
    request.send(chunk)
  })
}

export async function uploadVideo(id: string, file: File, progress: (percentage: number) => void) {
  const plan = await post<UploadPlan>(`/recordings/${id}/upload`)
  if (plan.complete) {
    progress(100)
    return
  }
  const chunks = plan.parts.map(({ number, url }) => ({
    url, blob: file.slice((number - 1) * plan.partSize, number * plan.partSize),
  }))
  let sent = file.size - chunks.reduce((total, part) => total + part.blob.size, 0)
  progress(Math.round(100 * sent / file.size))
  for (const { url, blob } of chunks) {
    await sendPart(url, blob, bytes => progress(Math.round(100 * (sent + bytes) / file.size)))
    sent += blob.size
  }
  progress(100)
}
