create table public.workspaces (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(name) between 1 and 100),
    created_at timestamptz not null default now(),
    storage_limit_bytes bigint not null default 5368709120 check (storage_limit_bytes > 0)
);

create table public.workspace_members (
    workspace_id uuid not null references public.workspaces on delete cascade,
    user_id text not null references public."user"(id) on delete cascade,
    role text not null check (role in ('owner', 'member')),
    primary key (workspace_id, user_id)
);

create index workspace_members_user_id_idx on public.workspace_members (user_id);
create unique index workspace_members_owner_idx on public.workspace_members (workspace_id) where role = 'owner';

create table public.workspace_invites (
    workspace_id uuid not null references public.workspaces on delete cascade,
    email text not null,
    token_hash bytea not null unique check (octet_length(token_hash) = 32),
    expires_at timestamptz not null,
    primary key (workspace_id, email)
);
