import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, loadRecording, post, type User, type ViewerData } from './api'
import { Brand, ErrorMessage, Player, useAction } from './ui'
import { Workspaces } from './workspaces'
import './styles.css'

function SignIn({ joining, onSignedIn }: { joining: boolean; onSignedIn: (user: User) => void }) {
  const action = useAction()
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)

  return <main className="auth-panel">
    <h1>{joining ? 'Join a workspace' : 'Sign in to Arrowclip'}</h1>
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      const code = new FormData(event.currentTarget).get('code')
      void action.run(async () => {
        if (codeSent) {
          const session = await post<{ user: User }>('/auth/sign-in/email-otp', { email, otp: String(code).trim() })
          onSignedIn(session.user)
        } else {
          await post('/auth/email-otp/send-verification-otp', { email: email.trim(), type: 'sign-in' })
          setEmail(email.trim())
          setCodeSent(true)
        }
      })
    }}>
      <label>Email
        <input type="email" value={email} onChange={event => setEmail(event.currentTarget.value)}
          autoComplete="email" required readOnly={codeSent} />
      </label>
      {codeSent && <label>Sign-in code
        <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
          maxLength={6} required autoFocus />
      </label>}
      <ErrorMessage>{action.error}</ErrorMessage>
      <button className="primary" disabled={action.busy}>{codeSent ? 'Sign in' : 'Email a sign-in code'}</button>
      {codeSent && <button type="button" disabled={action.busy} onClick={() => setCodeSent(false)}>Change email</button>}
    </form>
  </main>
}

function GuestRecording({ token }: { token: string }) {
  const [recording, setRecording] = useState<ViewerData>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const playReported = useRef(false)

  useEffect(() => {
    const request = new AbortController()
    loadRecording({ token }, request.signal).then(setRecording).catch(failure => {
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
    {error ? <section className="surface row">
      <ErrorMessage>{error}</ErrorMessage>
      <button type="button" onClick={reload}>Try again</button>
    </section> : recording ? <>
      <h1>{recording.title}</h1>
      <Player videoUrl={recording.videoUrl} transcript={recording.transcript} refresh={reload} onPlaying={() => {
        if (playReported.current) return
        playReported.current = true
        void post('/view-recording/played', { token }).catch(() => { playReported.current = false })
      }} />
    </> : <p role="status">Loading recording…</p>}
  </main>
}

function Account({ invite }: { invite: string | null }) {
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
        <span>{user.email}</span>
        <button type="button" disabled={signOut.busy} onClick={() =>
          void signOut.run(async () => {
            await post('/auth/sign-out')
            setUser(null)
          })
        }>Sign out</button>
      </div>}
    </header>
    {signOut.error && <div className="centered"><ErrorMessage>{signOut.error}</ErrorMessage></div>}
    {loadError ? <main className="centered stack">
      <ErrorMessage>{loadError}</ErrorMessage>
      <button type="button" onClick={() => {
        setLoadError('')
        setAttempt(current => current + 1)
      }}>Retry</button>
    </main> : user === undefined ? <main className="centered"><p role="status">Loading…</p></main> :
      user ? <Workspaces key={user.id} user={user} invite={invite} /> :
        <SignIn joining={!!invite} onSignedIn={setUser} />}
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
    <header className="topbar"><Brand /></header>
    <GuestRecording key={watch} token={watch} />
  </>
  return <Account invite={params.get('join')} />
}

createRoot(document.getElementById('root')!).render(<App />)
