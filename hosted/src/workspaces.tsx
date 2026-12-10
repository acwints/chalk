import { useEffect, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { client, linkFor, value, type Workspace } from './api'
import { CopyLink, ErrorMessage, useAction } from './ui'
import { Library } from './recordings'

type Member = { user_id: string; email: string; role: Workspace['role'] }

function Members({ workspace }: { workspace: Workspace }) {
  const [members, setMembers] = useState<Member[]>()
  const [showMembers, setShowMembers] = useState(false)
  const [inviteUrl, setInviteUrl] = useState('')
  const action = useAction()

  async function refresh() {
    setMembers(value(await client().rpc('list_workspace_members', { p_workspace_id: workspace.id })) as Member[])
  }

  return <section className="stack members">
    <h2>Members</h2>
    <button type="button" disabled={action.busy} aria-expanded={showMembers} onClick={() => {
      if (showMembers) {
        setShowMembers(false)
      } else {
        setShowMembers(true)
        void action.run(refresh)
      }
    }}>{showMembers ? 'Hide members' : 'Manage members'}</button>
    {showMembers && <>
      {members && <ul className="member-list">
        {members.map(member => <li key={member.user_id}>
          <div><span>{member.email}</span><small>{member.role === 'owner' ? 'Owner' : 'Member'}</small></div>
          {member.role === 'member' && <button type="button" disabled={action.busy}
            aria-label={`Remove ${member.email}`}
            onClick={() => {
              if (!window.confirm(`Remove ${member.email} from this workspace?`)) return
              void action.run(async () => {
                value(await client().rpc('remove_workspace_member', {
                  p_workspace_id: workspace.id, p_user_id: member.user_id,
                }))
                await refresh()
              })
            }}>Remove</button>}
        </li>)}
      </ul>}
      <form className="stack" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const email = new FormData(form).get('email')
        void action.run(async () => {
          const token = value(await client().rpc('create_workspace_invite', {
            p_workspace_id: workspace.id, p_email: String(email).trim(),
          })) as string
          setInviteUrl(linkFor('join', token))
          form.reset()
        })
      }}>
        <label>Invite by email<input name="email" type="email" required maxLength={254} /></label>
        <button type="submit" disabled={action.busy}>Create invite link</button>
      </form>
      {inviteUrl && <CopyLink key={inviteUrl} url={inviteUrl} />}
    </>}
    <ErrorMessage>{action.error}</ErrorMessage>
  </section>
}

function CreateWorkspace({ onCreated, onCancel }: { onCreated: (id: string) => Promise<void>; onCancel?: () => void }) {
  const action = useAction()
  return <form className="stack" onSubmit={event => {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    void action.run(async () => {
      const id = value(await client().rpc('create_workspace', { p_name: name })) as string
      await onCreated(id)
    })
  }}>
    <label>Workspace name<input name="name" required maxLength={100} /></label>
    <div className="row">
      <button className="primary" disabled={action.busy}>Create workspace</button>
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
    const list = client().from('workspaces').select('id, name, workspace_members!inner(role)')
      .eq('workspace_members.user_id', user.id).order('name')
    const rows = value(await (signal ? list.abortSignal(signal) : list))
    if (!signal?.aborted) {
      setWorkspaces((rows ?? []).map(row => ({ id: row.id, name: row.name, role: row.workspace_members[0].role })))
    }
  }

  useEffect(() => {
    const request = new AbortController()
    refresh(request.signal).catch(failure => {
      if (!request.signal.aborted) setLoadError(failure.message)
    })
    return () => request.abort()
  }, [user.id, loadAttempt])

  async function choose(id: string) {
    await refresh()
    setSelected(id)
    setCreating(false)
  }

  const workspace = workspaces?.find(item => item.id === selected) ?? workspaces?.[0]
  if (invite !== null) return <main className="auth-panel stack">
    <h1>Join workspace</h1>
    <p>Accepting as <strong>{user.email}</strong></p>
    <div className="row">
        <button className="primary" disabled={join.busy} onClick={() => void join.run(async () => {
        const id = value(await client().rpc('accept_workspace_invite', { p_token: invite })) as string
        window.history.replaceState(null, '', window.location.pathname)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        setSelected(id)
        setLoadError('')
        setLoadAttempt(current => current + 1)
      })}>Accept invite</button>
      <a href="/app/">Cancel</a>
    </div>
    <ErrorMessage>{join.error}</ErrorMessage>
  </main>
  if (loadError && !workspaces) return <main className="centered stack">
    <ErrorMessage>{loadError}</ErrorMessage>
    <button type="button" onClick={() => {
      setLoadError('')
      setLoadAttempt(current => current + 1)
    }}>Retry</button>
  </main>
  if (!workspaces) return <main className="centered"><p role="status">Loading workspaces…</p></main>
  if (!workspace) return <main className="auth-panel stack">
    <h1>Create a workspace</h1>
    <CreateWorkspace onCreated={choose} />
  </main>

  return <main className="workspace-layout">
    <aside className="workspace-sidebar stack">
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
          <button type="button" onClick={() => setCreating(true)}>New workspace</button>}
      </div>
      {workspace.role === 'owner' && <Members key={workspace.id} workspace={workspace} />}
    </aside>
    <Library key={workspace.id} workspace={workspace} userId={user.id} />
  </main>
}
