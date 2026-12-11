import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, loadRecording, post, type User, type ViewerData } from './api'
import { ConnectMac, SignIn } from './auth'
import { Brand, ErrorMessage, Player, PlayerLoading, useAction } from './ui'
import { Workspaces } from './workspaces'
import './styles.css'

function GuestRecording({ token }: { token: string }) {
  const [recording, setRecording] = useState<ViewerData>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const playReported = useRef(false)

  useEffect(() => {
    const request = new AbortController()
    loadRecording({ token }, request.signal).then(data => {
      if (!request.signal.aborted) setRecording(data)
    }).catch(failure => {
      if (request.signal.aborted) return
      setRecording(undefined)
      setError(failure.message)
    })
    return () => request.abort()
  }, [token, attempt])

  const reload = () => {
    setError('')
    setAttempt(current => current + 1)
  }

  return <main className="viewer">
    {error ? <section className="surface stack">
      <h1>Recording Unavailable</h1>
      <ErrorMessage>{error}</ErrorMessage>
      <button className="start" type="button" onClick={reload}>Try Again</button>
    </section> : recording ? <>
      <h1>{recording.title}</h1>
      <Player videoUrl={recording.videoUrl} transcript={recording.transcript} refresh={reload} onPlaying={() => {
        if (playReported.current) return
        playReported.current = true
        void post('/view-recording/played', { token }).catch(() => { playReported.current = false })
      }} />
    </> : <PlayerLoading />}
  </main>
}

function Account({ invite, deviceCode }: { invite: string | null; deviceCode: string | null }) {
  const [user, setUser] = useState<User | null | undefined>()
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const signOut = useAction()

  useEffect(() => {
    const request = new AbortController()
    api<{ user: User } | null>('/auth/get-session', { signal: request.signal }).then(session => {
      if (!request.signal.aborted) setUser(session?.user ?? null)
    }).catch(failure => {
      if (!request.signal.aborted) setLoadError(failure.message)
    })
    return () => request.abort()
  }, [attempt])

  return <>
    <header className="topbar">
      <Brand />
      {user && <div className="account row">
        {deviceCode === null && <span>{user.email}</span>}
        <button type="button" disabled={signOut.busy} onClick={() =>
          void signOut.run(async () => {
            await post('/auth/sign-out')
            setUser(null)
          })
        }>Sign Out</button>
      </div>}
    </header>
    {signOut.error && <div className="centered"><ErrorMessage>{signOut.error}</ErrorMessage></div>}
    {loadError ? <main className="centered stack">
      <ErrorMessage>{loadError}</ErrorMessage>
      <button className="start" type="button" onClick={() => {
        setLoadError('')
        setAttempt(current => current + 1)
      }}>Try Again</button>
    </main> : user === undefined ? <main className="centered"><p className="muted" role="status">Loading Arrowclip…</p></main> :
      !user ? <SignIn joining={invite !== null} deviceCode={deviceCode} onSignedIn={setUser} /> :
        deviceCode !== null ? <ConnectMac key={deviceCode} code={deviceCode} user={user} /> :
          <Workspaces key={user.id} user={user} invite={invite} />}
  </>
}

function App() {
  const [hash, setHash] = useState(window.location.hash)
  useEffect(() => {
    const change = () => setHash(window.location.hash)
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const params = new URLSearchParams(hash.slice(1))
  const watch = params.get('watch')
  if (watch !== null) return <>
    <header className="topbar">
      <Brand />
      <a className="control" href="/app/">Create a Workspace</a>
    </header>
    <GuestRecording key={watch} token={watch} />
  </>
  return <Account invite={params.get('join')} deviceCode={new URLSearchParams(window.location.search).get('user_code')} />
}

createRoot(document.getElementById('root')!).render(<App />)
