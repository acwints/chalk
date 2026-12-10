create extension if not exists pgcrypto with schema extensions;
create schema chalk_private;
revoke all on schema chalk_private from public;

create table public.workspaces (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(name) between 1 and 100),
    created_at timestamptz not null default now()
);

create table public.workspace_members (
    workspace_id uuid not null references public.workspaces on delete cascade,
    user_id uuid not null references auth.users on delete cascade,
    role text not null check (role in ('owner', 'member')),
    primary key (workspace_id, user_id)
);

create index workspace_members_user_id_idx on public.workspace_members (user_id);

create table public.recordings (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces on delete cascade,
    created_by uuid references auth.users on delete set null,
    title text not null check (char_length(title) between 1 and 200),
    transcript text check (char_length(transcript) <= 200000),
    status text not null default 'pending' check (status in ('pending', 'ready')),
    created_at timestamptz not null default now(),
    content_type text not null check (content_type in ('video/mp4', 'video/webm')),
    byte_size bigint not null check (byte_size between 1 and 262144000),
    has_share_link boolean not null default false,
    object_path text generated always as (workspace_id::text || '/' || id::text || '/video') stored unique
);

create index recordings_workspace_created_at_idx on public.recordings (workspace_id, created_at desc);

create table chalk_private.workspace_invites (
    workspace_id uuid not null references public.workspaces on delete cascade,
    email text not null,
    token_hash bytea not null unique,
    expires_at timestamptz not null,
    primary key (workspace_id, email)
);

create table chalk_private.recording_links (
    recording_id uuid primary key references public.recordings on delete cascade,
    token_hash bytea not null unique
);

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.recordings enable row level security;
revoke all on public.workspaces, public.workspace_members, public.recordings from public, anon, authenticated;
grant select on public.workspaces, public.workspace_members, public.recordings to authenticated;

create policy "Members read their own memberships"
on public.workspace_members for select to authenticated
using (user_id = (select auth.uid()));

create policy "Members read their workspaces"
on public.workspaces for select to authenticated
using (exists (
    select 1 from public.workspace_members m where m.workspace_id = workspaces.id
));

create policy "Members read workspace recordings when ready or managed"
on public.recordings for select to authenticated
using (exists (
    select 1 from public.workspace_members m
    where m.workspace_id = recordings.workspace_id
      and (recordings.status = 'ready' or m.role = 'owner' or m.user_id = recordings.created_by)
));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 262144000, array['video/mp4', 'video/webm']);

-- Keep the reservation and membership intact while Storage checks upload permission.
create function chalk_private.may_upload_recording(p_path text)
returns boolean
language sql security definer set search_path = ''
as $$
    select exists (
        select 1 from public.recordings r
        join public.workspace_members m on m.workspace_id = r.workspace_id
        where r.object_path = p_path
          and r.status = 'pending'
          and r.created_by = (select auth.uid())
          and m.user_id = r.created_by
        for key share of r, m
    );
$$;

revoke execute on function chalk_private.may_upload_recording(text) from public, anon;
grant usage on schema chalk_private to authenticated;
grant execute on function chalk_private.may_upload_recording(text) to authenticated;

create policy "Members upload their reserved recording video"
on storage.objects for insert to authenticated
with check (bucket_id = 'recordings' and chalk_private.may_upload_recording(name));

create policy "Members read visible workspace recording videos"
on storage.objects for select to authenticated
using (bucket_id = 'recordings' and exists (
    select 1 from public.recordings r where r.object_path = objects.name
));

create policy "Owners and uploaders remove recording videos"
on storage.objects for delete to authenticated
using (bucket_id = 'recordings' and exists (
    select 1 from public.recordings r
    join public.workspace_members m on m.workspace_id = r.workspace_id
    where r.object_path = objects.name and (r.created_by = m.user_id or m.role = 'owner')
));

create function public.create_workspace(p_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    workspace uuid;
begin
    if actor is null then
        raise exception 'Sign in to create a workspace.' using errcode = '42501';
    end if;
    if p_name is null or btrim(p_name) !~ '[^[:space:]]' or char_length(btrim(p_name)) > 100 then
        raise exception 'Enter a workspace name of 1 to 100 characters.' using errcode = '22023';
    end if;

    insert into public.workspaces (name) values (btrim(p_name)) returning id into workspace;
    insert into public.workspace_members (workspace_id, user_id, role) values (workspace, actor, 'owner');
    return workspace;
end;
$$;

create function public.create_workspace_invite(p_workspace_id uuid, p_email text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
    recipient text := lower(btrim(p_email));
    token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
    if not exists (
        select 1 from public.workspace_members
        where workspace_id = p_workspace_id and user_id = auth.uid() and role = 'owner'
    ) then
        raise exception 'Only workspace owners can invite members.' using errcode = '42501';
    end if;
    if recipient is null or char_length(recipient) > 254 or recipient !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
        raise exception 'Enter a valid email address.' using errcode = '22023';
    end if;

    insert into chalk_private.workspace_invites (workspace_id, email, token_hash, expires_at)
    values (p_workspace_id, recipient, extensions.digest(token, 'sha256'), now() + interval '7 days')
    on conflict (workspace_id, email) do update
    set token_hash = excluded.token_hash, expires_at = excluded.expires_at;
    return token;
end;
$$;

create function public.accept_workspace_invite(p_token text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    recipient text;
    workspace uuid;
begin
    select lower(u.email) into recipient from auth.users u
    where u.id = actor and u.email_confirmed_at is not null and not u.is_anonymous;

    if recipient is null then
        raise exception 'Sign in with the confirmed email address on the invitation.' using errcode = '42501';
    end if;
    if p_token is not null and p_token ~ '^[0-9a-f]{64}$' then
        delete from chalk_private.workspace_invites i
        where i.token_hash = extensions.digest(p_token, 'sha256')
          and i.email = recipient and i.expires_at > now()
        returning i.workspace_id into workspace;
    end if;
    if workspace is null then
        raise exception 'This invitation is unavailable for your email address.' using errcode = '22023';
    end if;

    insert into public.workspace_members (workspace_id, user_id, role) values (workspace, actor, 'member')
    on conflict (workspace_id, user_id) do nothing;
    return workspace;
end;
$$;

create function public.list_workspace_members(p_workspace_id uuid)
returns table (user_id uuid, email text, role text)
language plpgsql stable security definer set search_path = ''
as $$
begin
    if not exists (
        select 1 from public.workspace_members m
        where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.role = 'owner'
    ) then
        raise exception 'Only workspace owners can view the member roster.' using errcode = '42501';
    end if;

    return query
    select m.user_id, u.email::text, m.role from public.workspace_members m
    join auth.users u on u.id = m.user_id
    where m.workspace_id = p_workspace_id
    order by m.role desc, u.email;
end;
$$;

create function public.remove_workspace_member(p_workspace_id uuid, p_user_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
    if not exists (
        select 1 from public.workspace_members
        where workspace_id = p_workspace_id and user_id = auth.uid() and role = 'owner'
    ) then
        raise exception 'Only workspace owners can remove members.' using errcode = '42501';
    end if;
    if exists (
        select 1 from public.workspace_members
        where workspace_id = p_workspace_id and user_id = p_user_id and role = 'owner'
    ) then
        raise exception 'The workspace owner cannot be removed.' using errcode = '22023';
    end if;

    delete from public.workspace_members where workspace_id = p_workspace_id and user_id = p_user_id;
end;
$$;

create function public.begin_recording(
    p_workspace_id uuid, p_title text, p_transcript text, p_content_type text, p_byte_size bigint
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    recording uuid;
begin
    if not exists (
        select 1 from public.workspace_members where workspace_id = p_workspace_id and user_id = actor
    ) then
        raise exception 'Join the workspace to upload a recording.' using errcode = '42501';
    end if;
    if p_title is null or btrim(p_title) !~ '[^[:space:]]' or char_length(btrim(p_title)) > 200 then
        raise exception 'Enter a recording title of 1 to 200 characters.' using errcode = '22023';
    end if;
    if char_length(p_transcript) > 200000 then
        raise exception 'Use a transcript of at most 200,000 characters.' using errcode = '22023';
    end if;
    if p_content_type is null or p_content_type not in ('video/mp4', 'video/webm') then
        raise exception 'Choose an MP4 or WebM video.' using errcode = '22023';
    end if;
    if p_byte_size is null or p_byte_size not between 1 and 262144000 then
        raise exception 'Choose a video between 1 byte and 250 MiB.' using errcode = '22023';
    end if;

    insert into public.recordings (workspace_id, created_by, title, transcript, content_type, byte_size)
    values (p_workspace_id, actor, btrim(p_title), nullif(btrim(p_transcript), ''), p_content_type, p_byte_size)
    returning id into recording;
    return recording;
end;
$$;

create function public.finish_recording(p_recording_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    r public.recordings;
begin
    select rec.* into r
    from public.recordings rec join public.workspace_members m on m.workspace_id = rec.workspace_id
    where rec.id = p_recording_id and rec.created_by = auth.uid() and m.user_id = rec.created_by
    for update of rec;
    if not found then
        raise exception 'Only the uploader can finish this recording.' using errcode = '42501';
    end if;
    if not exists (
        select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = r.object_path
          and o.metadata ->> 'size' = r.byte_size::text and o.metadata ->> 'mimetype' = r.content_type
    ) then
        raise exception 'The uploaded video is missing or does not match the selected file.' using errcode = '22023';
    end if;

    update public.recordings set status = 'ready' where id = r.id and status = 'pending';
end;
$$;

create function chalk_private.lock_managed_recording(p_recording_id uuid)
returns public.recordings
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    r public.recordings;
begin
    select * into r from public.recordings where id = p_recording_id for update;
    if r.id is not null and not exists (
        select 1 from public.workspace_members m
        where m.workspace_id = r.workspace_id and m.user_id = actor
          and (r.created_by = actor or m.role = 'owner')
    ) then
        raise exception 'Recording unavailable.' using errcode = '42501';
    end if;
    return r;
end;
$$;

revoke execute on function chalk_private.lock_managed_recording(uuid) from public, anon, authenticated;

create function public.delete_recording(p_recording_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    r public.recordings := chalk_private.lock_managed_recording(p_recording_id);
begin
    if exists (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = r.object_path) then
        raise exception 'Remove the video from storage first.' using errcode = '22023';
    end if;

    delete from public.recordings where id = r.id;
end;
$$;

create function public.create_recording_link(p_recording_id uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
    r public.recordings := chalk_private.lock_managed_recording(p_recording_id);
    token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
    if r.status is distinct from 'ready' or not exists (
        select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = r.object_path
    ) then
        raise exception 'Upload the recording before creating a viewing link.' using errcode = '22023';
    end if;

    insert into chalk_private.recording_links (recording_id, token_hash)
    values (r.id, extensions.digest(token, 'sha256'))
    on conflict (recording_id) do update set token_hash = excluded.token_hash;
    update public.recordings set has_share_link = true where id = r.id;
    return token;
end;
$$;

create function public.revoke_recording_link(p_recording_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    r public.recordings := chalk_private.lock_managed_recording(p_recording_id);
begin
    delete from chalk_private.recording_links where recording_id = r.id;
    update public.recordings set has_share_link = false where id = r.id;
end;
$$;

create function public.resolve_recording_link(p_token text)
returns table (title text, transcript text, object_path text)
language sql stable security definer set search_path = ''
as $$
    select r.title, r.transcript, r.object_path
    from chalk_private.recording_links l
    join public.recordings r on r.id = l.recording_id
    where p_token ~ '^[0-9a-f]{64}$' and l.token_hash = extensions.digest(p_token, 'sha256')
      and r.status = 'ready'
      and exists (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = r.object_path);
$$;

revoke execute on function
    public.create_workspace(text), public.create_workspace_invite(uuid, text), public.accept_workspace_invite(text),
    public.list_workspace_members(uuid), public.remove_workspace_member(uuid, uuid),
    public.begin_recording(uuid, text, text, text, bigint), public.finish_recording(uuid), public.delete_recording(uuid),
    public.create_recording_link(uuid), public.revoke_recording_link(uuid), public.resolve_recording_link(text)
from public, anon, authenticated, service_role;

grant execute on function
    public.create_workspace(text), public.create_workspace_invite(uuid, text), public.accept_workspace_invite(text),
    public.list_workspace_members(uuid), public.remove_workspace_member(uuid, uuid),
    public.begin_recording(uuid, text, text, text, bigint), public.finish_recording(uuid), public.delete_recording(uuid),
    public.create_recording_link(uuid), public.revoke_recording_link(uuid)
to authenticated;

grant execute on function public.resolve_recording_link(text) to service_role;
