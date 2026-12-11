import { useEffect, useState, type ReactNode } from 'react'
import { api, daysLeft, linkFor, post, seatPrice, type User, type Workspace } from './api'
import { Brand, CopyLink, ErrorMessage, formatDay, useAction } from './ui'
import { Library } from './recordings'

type Member = { user_id: string; email: string; role: Workspace['role'] }
type View = 'recordings' | 'team' | 'billing'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

function Team({ workspace, onChanged }: { workspace: Workspace; onChanged: () => void }) {
  const [members, setMembers] = useState<Member[]>()
  const [inviteUrl, setInviteUrl] = useState('')
  const action = useAction()

  async function refresh() {
    setMembers(await api<Member[]>(`/workspaces/${workspace.id}/members`))
  }
  useEffect(() => { void action.run(refresh) }, [workspace.id])

  return <section className="stack narrow">
    <div className="section-title">
      <h1>Team</h1>
      {workspace.access === 'active' && <span className="tag">{workspace.member_count} Of {plural(workspace.seats, 'Seat')} In Use</span>}
    </div>
    {members ? <ul className="member-list">
      {members.map(member => <li key={member.user_id}>
        <span className="member-email">{member.email}</span>
        <span className="tag">{member.role === 'owner' ? 'Owner' : 'Member'}</span>
        {member.role === 'member' && <button className="button quiet danger" type="button" disabled={action.busy}
          aria-label={`Remove ${member.email}`}
          onClick={() => {
            if (!window.confirm(`Remove ${member.email} from this workspace?`)) return
            void action.run(async () => {
              await api<void>(`/workspaces/${workspace.id}/members/${encodeURIComponent(member.user_id)}`, { method: 'DELETE' })
              await refresh()
              onChanged()
            })
          }}>Remove</button>}
      </li>)}
    </ul> : action.busy && <p className="muted" role="status">Loading Members…</p>}
    <form className="panel stack" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const email = new FormData(form).get('email')
      void action.run(async () => {
        const token = await post<string>(`/workspaces/${workspace.id}/invites`, { email: String(email).trim() })
        setInviteUrl(linkFor('join', token))
        form.reset()
      })
    }}>
      <h2>Invite A Teammate</h2>
      <div className="inline-form">
        <label className="field">Email<input className="input" name="email" type="email" required maxLength={254} /></label>
        <button className="button primary" type="submit" disabled={action.busy}>Create Invite Link</button>
      </div>
      {inviteUrl && <>
        <CopyLink key={inviteUrl} url={inviteUrl} label="Invite Link" fresh />
        <p className="muted small">Works for that email address for 7 days.</p>
      </>}
    </form>
    <ErrorMessage>{action.error}</ErrorMessage>
  </section>
}

function Billing({ workspace }: { workspace: Workspace }) {
  const action = useAction()
  const paid = workspace.access === 'active'
  const seats = paid ? workspace.seats : workspace.member_count
  const remaining = daysLeft(workspace.trial_ends_at)

  const open = (path: string) => void action.run(async () => {
    const { url } = await post<{ url: string }>(`/workspaces/${workspace.id}/billing/${path}`)
    window.location.assign(url)
  })

  return <section className="stack narrow">
    <div className="section-title">
      <h1>Billing</h1>
      <span className={workspace.access === 'trial' || workspace.access === 'paused' ? 'tag signal' : 'tag'}>
        {paid ? 'Subscribed' : workspace.access === 'trial' ? `Trial: ${plural(remaining, 'Day')} Left`
          : workspace.access === 'paused' ? 'Trial Ended' : 'Pilot'}
      </span>
    </div>
    <div className="panel stack">
      <p className="plan-price"><strong>{dollars.format(seatPrice)}</strong> Per Seat, Per Month</p>
      <dl className="facts-list">
        <div><dt>Seats</dt><dd>{seats}</dd></div>
        <div><dt>Monthly Total</dt><dd>{dollars.format(seats * seatPrice)}</dd></div>
        {paid && workspace.paid_through && <div><dt>Paid Through</dt><dd>{formatDay(workspace.paid_through)}</dd></div>}
        {workspace.access === 'trial' && <div><dt>Trial Ends</dt><dd>{formatDay(workspace.trial_ends_at)}</dd></div>}
        <div><dt>Storage</dt><dd>25 GB Per Seat</dd></div>
        <div><dt>Viewers</dt><dd>Free</dd></div>
      </dl>
      {workspace.access === 'paused' && <p>Uploads and viewing links are paused. Members can still watch and download.</p>}
      {workspace.access === 'open' ? <p className="muted">Billing is not turned on yet. Nothing is charged.</p> :
        <div className="row">
          {paid ? <button className="button primary" type="button" disabled={action.busy} onClick={() => open('portal')}>Manage Billing</button> :
            <button className="button signal" type="button" disabled={action.busy} onClick={() => open('checkout')}>
              {action.busy ? 'Opening Checkout…' : 'Subscribe'}
            </button>}
          {workspace.access === 'trial' && remaining > 2 && <span className="muted small">First charge on {formatDay(workspace.trial_ends_at)}.</span>}
        </div>}
      <ErrorMessage>{action.error}</ErrorMessage>
    </div>
  </section>
}

function CreateWorkspace({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const action = useAction()
  return <form className="panel stack narrow" onSubmit={event => {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    void action.run(async () => {
      if (!name) throw new Error('Enter a workspace name.')
      onCreated(await post<string>('/workspaces', { name }))
    })
  }}>
    <h1>New Workspace</h1>
    <label className="field">Workspace Name<input className="input" name="name" required maxLength={100} autoFocus /></label>
    <div className="row">
      <button className="button primary" disabled={action.busy}>Create Workspace</button>
      <button className="button" type="button" disabled={action.busy} onClick={onCancel}>Cancel</button>
    </div>
    <ErrorMessage>{action.error}</ErrorMessage>
  </form>
}

export function Workspaces({ user, invite, account, signOutError }: {
  user: User
  invite: string | null
  account: ReactNode
  signOutError: string
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>()
  const [selected, setSelected] = useState<string>()
  const [view, setView] = useState<View>('recordings')
  const [creating, setCreating] = useState(false)
  // Choosing a section again returns to its first screen, such as the library from an open recording.
  const [visit, setVisit] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const join = useAction()
  const reload = () => setLoadAttempt(current => current + 1)

  useEffect(() => {
    const request = new AbortController()
    void (async () => {
      // Returning from checkout: confirm it before reading the workspace so the plan shows as paid at once.
      const query = new URLSearchParams(window.location.search)
      const checkout = query.get('checkout')
      const paidWorkspace = query.get('workspace')
      if (checkout && paidWorkspace) {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash)
        await post(`/workspaces/${paidWorkspace}/billing/confirm`, { sessionId: checkout }).catch(() => {})
        setSelected(paidWorkspace)
        setView('billing')
      }
      let rows = await api<Workspace[]>('/workspaces', { signal: request.signal })
      // A new account starts in its own workspace. An invited person joins the team's instead.
      if (!rows.length && invite === null) {
        await post('/workspaces')
        rows = await api<Workspace[]>('/workspaces', { signal: request.signal })
      }
      if (!request.signal.aborted) setWorkspaces(rows)
    })().catch(failure => {
      if (!request.signal.aborted) setLoadError(failure.message)
    })
    return () => request.abort()
  }, [user.id, loadAttempt])

  const workspace = workspaces?.find(item => item.id === selected) ?? workspaces?.[0]
  const owner = workspace?.role === 'owner'
  const shell = (content: ReactNode, chrome?: ReactNode) => <>
    <header className="topbar">
      <Brand />
      {chrome}
      {account}
    </header>
    {signOutError && <div className="centered"><ErrorMessage>{signOutError}</ErrorMessage></div>}
    {content}
  </>

  if (invite !== null) return shell(<main className="auth-panel stack">
    <h1>Join A Workspace</h1>
    <p>Accepting as <strong>{user.email}</strong></p>
    <div className="row">
      <button className="button primary" disabled={join.busy} onClick={() => void join.run(async () => {
        const id = await post<string>('/workspace-invites/accept', { token: invite })
        window.history.replaceState(null, '', window.location.pathname)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        setSelected(id)
        setWorkspaces(undefined)
        setLoadError('')
        reload()
      })}>Accept Invite</button>
      <a className="button" href="/app/">Cancel</a>
    </div>
    <ErrorMessage>{join.error}</ErrorMessage>
  </main>)
  if (loadError && !workspaces) return shell(<main className="centered stack">
    <ErrorMessage>{loadError}</ErrorMessage>
    <button className="button start" type="button" onClick={() => {
      setLoadError('')
      reload()
    }}>Try Again</button>
  </main>)
  if (!workspace) return shell(<main className="centered"><p className="muted" role="status">Loading Workspace…</p></main>)

  const remaining = daysLeft(workspace.trial_ends_at)
  return shell(<>
    {workspace.access === 'paused' ? <div className="notice" role="status">
      <p>{owner ? 'Your free trial has ended. Uploads and viewing links are paused.'
        : 'This workspace is paused. Ask its owner to subscribe.'}</p>
      {owner && view !== 'billing' && <button className="button signal" type="button" onClick={() => setView('billing')}>Subscribe</button>}
    </div> : workspace.access === 'trial' && owner && view !== 'billing' && <div className="notice quiet" role="status">
      <p>Free Trial: {plural(remaining, 'Day')} Left</p>
      <button className="button" type="button" onClick={() => setView('billing')}>Subscribe</button>
    </div>}
    <main className="workspace">
      {creating ? <CreateWorkspace onCancel={() => setCreating(false)} onCreated={id => {
        setCreating(false)
        setSelected(id)
        setView('recordings')
        reload()
      }} /> : view === 'team' && owner ? <Team key={workspace.id} workspace={workspace} onChanged={reload} /> :
        view === 'billing' && owner ? <Billing key={workspace.id} workspace={workspace} /> :
          <Library key={`${workspace.id}:${visit}`} workspace={workspace} userId={user.id} onInvite={() => setView('team')} />}
    </main>
  </>, <div className="workspace-nav">
    <span className="select workspace-switch"><select aria-label="Workspace" value={workspace.id} onChange={event => {
      if (event.currentTarget.value === 'new') return setCreating(true)
      setSelected(event.currentTarget.value)
      setCreating(false)
      setView('recordings')
    }}>
      {workspaces!.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      <option value="new">New Workspace…</option>
    </select></span>
    {owner && <nav className="tabs" aria-label="Workspace Sections">
      {(['recordings', 'team', 'billing'] as const).map(name =>
        <button key={name} type="button" aria-current={!creating && view === name ? 'page' : undefined} onClick={() => {
          setCreating(false)
          setView(name)
          setVisit(current => current + 1)
        }}>{name[0].toUpperCase() + name.slice(1)}</button>)}
    </nav>}
  </div>)
}
