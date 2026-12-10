alter table public.workspaces
    add column storage_limit_bytes bigint not null default 5368709120
    check (storage_limit_bytes > 0);

alter table public.recordings
    add column discarded_at timestamptz,
    add column cleanup_claimed_at timestamptz;

-- A pending path can hold any file up to the bucket limit until Storage reports its actual bytes.
create function chalk_private.recording_storage(p_workspace_id uuid)
returns table (stored_bytes bigint, reserved_bytes bigint)
language sql stable set search_path = ''
as $$
    select
        coalesce(sum(r.byte_size) filter (where r.status = 'ready' and r.discarded_at is null), 0)::bigint,
        count(*) filter (where r.status = 'pending') * 262144000::bigint
            + coalesce(sum(r.byte_size) filter (where r.status = 'ready' and r.discarded_at is not null), 0)::bigint
    from public.recordings r
    where r.workspace_id = p_workspace_id;
$$;

revoke execute on function chalk_private.recording_storage(uuid) from public, anon, authenticated;

create function public.workspace_storage_usage(p_workspace_id uuid)
returns table (stored_bytes bigint, reserved_bytes bigint, used_bytes bigint, limit_bytes bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
    quota bigint;
begin
    select w.storage_limit_bytes into quota
    from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id and m.user_id = auth.uid()
    where w.id = p_workspace_id;
    if not found then
        raise exception 'Workspace unavailable.' using errcode = '42501';
    end if;

    return query select usage.stored_bytes, usage.reserved_bytes,
        usage.stored_bytes + usage.reserved_bytes, quota
    from chalk_private.recording_storage(p_workspace_id) usage;
end;
$$;

revoke execute on function public.workspace_storage_usage(uuid) from public, anon, authenticated;
grant execute on function public.workspace_storage_usage(uuid) to authenticated;

create or replace function public.begin_recording(
    p_workspace_id uuid, p_title text, p_transcript text, p_content_type text, p_byte_size bigint
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    recording uuid;
    quota bigint;
    used bigint;
begin
    select w.storage_limit_bytes into quota
    from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id and m.user_id = actor
    where w.id = p_workspace_id
    for no key update of w
    for key share of m;
    if not found then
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

    select usage.stored_bytes + usage.reserved_bytes into used
    from chalk_private.recording_storage(p_workspace_id) usage;
    if used + 262144000 > quota then
        raise exception 'A new upload needs 250 MiB of free workspace storage. Finish any incomplete uploads or delete a recording and retry after cleanup.'
            using errcode = '22023';
    end if;

    insert into public.recordings (workspace_id, created_by, title, transcript, content_type, byte_size)
    values (p_workspace_id, actor, btrim(p_title), nullif(btrim(p_transcript), ''), p_content_type, p_byte_size)
    returning id into recording;
    return recording;
end;
$$;

alter policy "Members read workspace recordings when ready or managed" on public.recordings
using (discarded_at is null and exists (
    select 1 from public.workspace_members m
    where m.workspace_id = recordings.workspace_id
      and (recordings.status = 'ready' or m.role = 'owner' or m.user_id = recordings.created_by)
));

drop policy "Owners and uploaders remove recording videos" on storage.objects;

alter policy "Members read visible workspace recording videos" on storage.objects
using (
    bucket_id = 'recordings'
    and storage.allow_only_operation('storage.object.get_authenticated_info')
    and exists (select 1 from public.recordings r where r.object_path = objects.name)
);

create or replace function chalk_private.may_upload_recording(p_path text)
returns boolean
language sql security definer set search_path = ''
as $$
    select exists (
        select 1 from public.recordings r
        join public.workspace_members m on m.workspace_id = r.workspace_id
        where r.object_path = p_path
          and r.status = 'pending'
          and r.discarded_at is null
          and r.cleanup_claimed_at is null
          and r.created_at > now() - interval '24 hours'
          and r.created_by = (select auth.uid())
          and m.user_id = r.created_by
        for key share of r, m
    );
$$;

create or replace function public.finish_recording(p_recording_id uuid)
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
    if r.discarded_at is not null or r.cleanup_claimed_at is not null then
        raise exception 'This upload has expired. Start a new upload.' using errcode = '22023';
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

create or replace function chalk_private.lock_managed_recording(p_recording_id uuid)
returns public.recordings
language plpgsql security definer set search_path = ''
as $$
declare
    actor uuid := auth.uid();
    r public.recordings;
begin
    select * into r from public.recordings where id = p_recording_id and discarded_at is null for update;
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

create or replace function public.delete_recording(p_recording_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    r public.recordings := chalk_private.lock_managed_recording(p_recording_id);
begin
    -- Keep the object in place until preauthorized uploads have drained. Storage rejects an overwrite.
    update public.recordings set discarded_at = now(), has_share_link = false where id = r.id;
    delete from chalk_private.recording_links where recording_id = r.id;
end;
$$;

create index recordings_cleanup_idx on public.recordings (created_at)
where status = 'pending' or discarded_at is not null;

create function public.claim_recording_cleanup()
returns table (id uuid, object_path text)
language sql security definer set search_path = ''
as $$
    with due as (
        select r.id
        from public.recordings r
        where (
            (r.discarded_at is not null and r.discarded_at <= now() - interval '1 hour')
            or (r.discarded_at is null and r.status = 'pending' and r.created_at <= now() - interval '72 hours')
        )
        and (r.cleanup_claimed_at is null or r.cleanup_claimed_at <= now() - interval '15 minutes')
        order by r.created_at, r.id
        limit 50
        for update skip locked
    )
    update public.recordings r
    set cleanup_claimed_at = now()
    from due where r.id = due.id
    returning r.id, r.object_path;
$$;

create function public.finish_recording_cleanup(p_recording_ids uuid[])
returns bigint
language sql security definer set search_path = ''
as $$
    with removed as (
        delete from public.recordings r
        where r.id = any(p_recording_ids)
          and r.cleanup_claimed_at is not null
          and (r.status = 'pending' or r.discarded_at is not null)
          and not exists (
              select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = r.object_path
          )
        returning r.id
    )
    select count(*) from removed;
$$;

revoke execute on function public.claim_recording_cleanup(), public.finish_recording_cleanup(uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.claim_recording_cleanup(), public.finish_recording_cleanup(uuid[])
to service_role;
