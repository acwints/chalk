import { useRef, useState, type ReactNode } from 'react'

export function useAction() {
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong. Try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return { busy, error, run, clear: () => setError('') }
}

export function Brand() {
  return <a className="brand" href="/" aria-label="Arrowclip home">
    <img className="brand-mark" src="/arrowclip-icon.png" width="28" height="28" alt="" />
    Arrowclip
  </a>
}

export function ErrorMessage({ children }: { children: ReactNode }) {
  return children ? <p className="error" role="alert">{children}</p> : null
}

export function CopyLink({ url, label = 'Share Link' }: { url: string; label?: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  return <div className="copy-link">
    <input ref={field} aria-label={label} readOnly value={url} onFocus={event => event.currentTarget.select()} />
    <button className="primary" type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(url)
        setCopied(true)
      } catch {
        field.current?.focus()
        field.current?.select()
      }
    }}>{copied ? 'Copied' : 'Copy Link'}</button>
    {copied && <span className="sr-only" role="status">Link copied.</span>}
  </div>
}

export function PlayerLoading() {
  return <div className="player-loading" role="status">Loading recording…</div>
}

export function Player({ videoUrl, transcript, refresh, onPlaying }: {
  videoUrl: string
  transcript: string | null
  refresh: () => void
  onPlaying?: () => void
}) {
  const position = useRef(0)
  const [playbackError, setPlaybackError] = useState(false)
  return <>
    <video
      src={videoUrl}
      controls
      playsInline
      preload="metadata"
      onError={() => setPlaybackError(true)}
      onPlaying={onPlaying}
      onTimeUpdate={event => { position.current = event.currentTarget.currentTime }}
      onLoadedMetadata={event => {
        if (position.current) event.currentTarget.currentTime = position.current
        setPlaybackError(false)
      }}
      aria-label="Recording playback"
    />
    {playbackError && <div className="row playback-error">
      <ErrorMessage>Could not play this video.</ErrorMessage>
      <button type="button" onClick={refresh}>Reload Video</button>
    </div>}
    {transcript && <section className="transcript" aria-label="Transcript">
      <h2>Transcript</h2>
      <p>{transcript}</p>
    </section>}
  </>
}
