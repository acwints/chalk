import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { check, client, loadRecording, supabase, type ViewerData } from './api'
import { Brand, ErrorMessage, Player, useAction } from './ui'
import { Workspaces } from './workspaces'
import './styles.css'

function SignIn({ joining }: { joining: boolean }) {
  const action = useAction()
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)

  return <main className="auth-panel">
    <h1>{joining ? 'Join a workspace' : 'Sign in to Chalk'}</h1>
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      const code = new FormData(event.currentTarget).get('code')
      void action.run(async () => {
        if (codeSent) {
          check(await client().auth.verifyOtp({ email, token: String(code).trim(), type: 'email' }))
        } else {
          check(await client().auth.signInWithOtp({ email: email.trim() }))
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
      <Player videoUrl={recording.videoUrl} transcript={recording.transcript} refresh={reload} />
    </> : <p role="status">Loading recording…</p>}
  </main>
}

function Account({ invite }: { invite: string | null }) {
  const [session, setSession] = useState<Session | null | undefined>()
  const signOut = useAction()

  useEffect(() => {
    const { data } = client().auth.onAuthStateChange((_event, nextSession) => setSession(nextSession))
    return () => data.subscription.unsubscribe()
  }, [])

  return <>
    <header className="topbar">
      <Brand />
      {session && <div className="account row">
        <span>{session.user.email}</span>
        <button type="button" disabled={signOut.busy} onClick={() =>
          void signOut.run(async () => { check(await client().auth.signOut({ scope: 'local' })) })
        }>Sign out</button>
      </div>}
    </header>
    {signOut.error && <div className="centered"><ErrorMessage>{signOut.error}</ErrorMessage></div>}
    {session === undefined ? <main className="centered"><p role="status">Loading…</p></main> :
      session ? <Workspaces key={session.user.id} user={session.user} invite={invite} /> :
        <SignIn joining={!!invite} />}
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
  if (!supabase) return <>
    <header className="topbar"><Brand /></header>
    <main className="centered"><ErrorMessage>Chalk Hosted is missing its Supabase configuration.</ErrorMessage></main>
  </>
  if (watch !== null) return <>
    <header className="topbar"><Brand /></header>
    <GuestRecording key={watch} token={watch} />
  </>
  return <Account invite={params.get('join')} />
}

createRoot(document.getElementById('root')!).render(<App />)
