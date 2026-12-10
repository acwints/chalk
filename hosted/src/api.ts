import { createClient } from '@supabase/supabase-js'

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const storageUrl = import.meta.env.VITE_STORAGE_URL || supabaseUrl
const playbackApi = import.meta.env.VITE_CHALK_API_URL || supabaseUrl
export const supabase = supabaseUrl && publishableKey ? createClient(supabaseUrl, publishableKey) : null

export const maxVideoBytes = 250 * 1024 * 1024
export const maxTranscriptLength = 200_000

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
}
export type ViewerData = { title: string; transcript: string | null; videoUrl: string }

export function check({ error }: { error: { message: string } | null }) {
  if (error) throw new Error(error.message)
}

export function value<T>(response: { data: T; error: { message: string } | null }): T {
  check(response)
  const { data } = response
  return data
}

export function client() {
  if (!supabase) throw new Error('Chalk Hosted is missing its Supabase configuration.')
  return supabase
}

export function objectPath(recording: Pick<Recording, 'workspace_id' | 'id'>) {
  return `${recording.workspace_id}/${recording.id}/video`
}

export const bucket = () => client().storage.from('recordings')

export function linkFor(kind: 'join' | 'watch', token: string) {
  const url = new URL('/app/', window.location.origin)
  url.hash = `${kind}=${token}`
  return url.href
}

async function accessToken() {
  const auth = await client().auth.getSession()
  check(auth)
  if (!auth.data.session) throw new Error('Sign in again to continue.')
  return auth.data.session.access_token
}

export async function loadRecording(target: { token: string } | { recordingId: string }, signal: AbortSignal): Promise<ViewerData> {
  const endpoint = new URL('/functions/v1/view-recording', playbackApi)
  const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: publishableKey }
  if ('recordingId' in target) headers.Authorization = `Bearer ${await accessToken()}`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(target),
    signal,
  })
  if (response.status === 404) {
    throw new Error('token' in target ? 'This recording link is unavailable.' : 'This recording is unavailable.')
  }
  if (!response.ok) throw new Error('Could not load this recording. Try again.')
  const data: ViewerData = await response.json()
  return { ...data, videoUrl: new URL(data.videoUrl, supabaseUrl).href }
}

export async function uploadVideo(file: File, path: string, contentType: string, progress: (percentage: number) => void) {
  const token = await accessToken()
  const { Upload } = await import('tus-js-client')

  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint: new URL('/storage/v1/upload/resumable', storageUrl).href,
      headers: { authorization: `Bearer ${token}`, apikey: publishableKey },
      chunkSize: 6 * 1024 * 1024,
      retryDelays: [0, 1_000, 3_000, 8_000],
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      fingerprint: async () => `chalk:${storageUrl}:${path}:${file.name}:${file.size}:${file.lastModified}`,
      metadata: { bucketName: 'recordings', objectName: path, contentType, cacheControl: '0' },
      onProgress: (sent, total) => progress(Math.round(100 * sent / total)),
      onSuccess: () => resolve(),
      onError: reject,
    })

    upload.findPreviousUploads().then(([previous]) => {
      if (previous) upload.resumeFromPreviousUpload(previous)
      upload.start()
    }).catch(reject)
  })
}
