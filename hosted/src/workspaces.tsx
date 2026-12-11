import { useEffect, useState } from 'react'
import { api, linkFor, post, type User, type Workspace } from './api'
import { CopyLink, ErrorMessage, useAction } from './ui'
import { Library } from './recordings'

type Member = { user_id: string; email: string; role: Workspace['role'] }

function Members({ workspace }: { workspace: Workspace }) {
  const [members, setMembers] = useState<Member[]>()
  const [showMembers, setShowMembers] = useState(false)
  const [inviteUrl, setInviteUrl] = useState('')
  const action = useAction()

  async function refresh() {
    setMembers(await api<Member[]>(`/workspaces/${workspace.id}/members`))
  }

  return <section className="stack members">
    <button className="disclosure" type="button" disabled={action.busy} aria-expanded={showMembers} aria-controls="workspace-members" onClick={() => {
      if (showMembers) {
        setShowMembers(false)
      } else {
        setShowMembers(true)
        void action.run(refresh)
      }
    }}>Members</button>
    {showMembers && <div className="stack" id="workspace-members">
      {members ? <ul className="member-list">
        {members.map(member => <li key={member.user_id}>
          <div><span>{member.email}</span><small>{member.role === 'owner' ? 'Owner' : 'Member'}</small></div>
          {member.role === 'member' && <button type="button" disabled={action.busy}
            aria-label={`Remove ${member.email}`}
            onClick={() => {
              if (!window.confirm(`Remove ${member.email} from this workspace?`)) return
              void action.run(async () => {
                await api<void>(`/workspaces/${workspace.id}/members/${encodeURIComponent(member.user_id)}`, { method: 'DELETE' })
                await refresh()
              })
            }}>Remove</button>}
        </li>)}
      </ul> : action.busy && <p className="muted" role="status">Loading members…</p>}
      <form className="stack" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const email = new FormData(form).get('email')
        void action.run(async () => {
          const token = await post<string>(`/workspaces/${workspace.id}/invites`, { email: String(email).trim() })
          setInviteUrl(linkFor('join', token))
          form.reset()
        })
      }}>
        <label>Invite by Email<input name="email" type="email" required maxLength={254} /></label>
        <button type="submit" disabled={action.busy}>Create Invite Link</button>
      </form>
      {inviteUrl && <CopyLink key={inviteUrl} url={inviteUrl} label="Invite Link" />}
    </div>}
    <ErrorMessage>{action.error}</ErrorMessage>
  </section>
}

function CreateWorkspace({ onCreated, onCancel }: { onCreated: (workspace: Workspace) => void; onCancel?: () => void }) {
  const action = useAction()
  return <form className="stack" onSubmit={event => {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    void action.run(async () => {
      if (!name) throw new Error('Enter a workspace name.')
      const id = await post<string>('/workspaces', { name })
      onCreated({ id, name, role: 'owner' })
    })
  }}>
    <label>Workspace Name<input name="name" required maxLength={100} /></label>
    <div className="row">
      <button className="primary" disabled={action.busy}>Create Workspace</button>
      {onCancel && <button type="button" disabled={action.busy} onClick={onCancel}>Cancel</button>}
    </div>
    <ErrorMessage>{action.error}</ErrorMessage>
  </form>
}

export function Workspaces({ user, invite }: { user: User; invite: string | null }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>()
  const [selected, setSelected] = useState<string>()
  const [creating, setCreating] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const join = useAction()

  async function refresh(signal?: AbortSignal) {
    const rows = await api<Workspace[]>('/workspaces', { signal })
    if (!signal?.aborted) setWorkspaces(rows)
  }

  useEffect(() => {
    const request = new AbortController()
    refresh(request.signal).catch(failure => {
      if (!request.signal.aborted) setLoadError(failure.message)
    })
    return () => request.abort()
  }, [user.id, loadAttempt])

  function choose(workspace: Workspace) {
    setWorkspaces(existing => [...(existing ?? []), workspace])
    setSelected(workspace.id)
    setCreating(false)
  }

  const workspace = workspaces?.find(item => item.id === selected) ?? workspaces?.[0]
  if (invite !== null) return <main className="auth-panel stack">
    <h1>Join a Workspace</h1>
    <p>Accepting as <strong>{user.email}</strong></p>
    <div className="row">
      <button className="primary" disabled={join.busy} onClick={() => void join.run(async () => {
        const id = await post<string>('/workspace-invites/accept', { token: invite })
        window.history.replaceState(null, '', window.location.pathname)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        setSelected(id)
        setWorkspaces(undefined)
        setLoadError('')
        setLoadAttempt(current => current + 1)
      })}>Accept Invite</button>
      <a className="control" href="/app/">Cancel</a>
    </div>
    <ErrorMessage>{join.error}</ErrorMessage>
  </main>
  if (loadError && !workspaces) return <main className="centered stack">
    <ErrorMessage>{loadError}</ErrorMessage>
    <button className="start" type="button" onClick={() => {
      setLoadError('')
      setLoadAttempt(current => current + 1)
    }}>Try Again</button>
  </main>
  if (!workspaces) return <main className="centered"><p className="muted" role="status">Loading workspaces…</p></main>
  if (!workspace) return <main className="auth-panel stack">
    <h1>Create a Workspace</h1>
    <CreateWorkspace onCreated={choose} />
  </main>

  return <main className="workspace-layout">
    <aside className="workspace-sidebar stack" aria-label="Workspace Settings">
      <div className="stack workspace-switcher">
        <label>Workspace
          <span className="select-control"><select value={workspace.id} onChange={event => {
            setSelected(event.currentTarget.value)
            setCreating(false)
          }}>
            {workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></span>
        </label>
        {creating ? <CreateWorkspace onCreated={choose} onCancel={() => setCreating(false)} /> :
          <button type="button" onClick={() => setCreating(true)}>New Workspace</button>}
      </div>
      {workspace.role === 'owner' && <Members key={workspace.id} workspace={workspace} />}
    </aside>
    <Library key={workspace.id} workspace={workspace} userId={user.id} />
  </main>
}
