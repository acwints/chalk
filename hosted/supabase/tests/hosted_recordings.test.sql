begin;
create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at) values
    ('10000000-0000-4000-8000-000000000001', 'owner@chalk.test', now()),
    ('10000000-0000-4000-8000-000000000002', 'member@chalk.test', now()),
    ('10000000-0000-4000-8000-000000000003', 'outsider@chalk.test', now()),
    ('10000000-0000-4000-8000-000000000004', 'unconfirmed@chalk.test', null);

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $$ begin
    perform set_config('chalk_test.workspace', create_workspace('  Chalk Beta  ')::text, true);
    perform set_config('chalk_test.invite', create_workspace_invite(
        current_setting('chalk_test.workspace')::uuid, 'Member@chalk.test'
    ), true);
    perform set_config('chalk_test.unconfirmed_invite', create_workspace_invite(
        current_setting('chalk_test.workspace')::uuid, 'unconfirmed@chalk.test'
    ), true);
end $$;

select is(
    (select name from workspaces where id = current_setting('chalk_test.workspace')::uuid),
    'Chalk Beta', 'workspace owner can read the created workspace'
);
select matches(current_setting('chalk_test.invite'), '^[0-9a-f]{64}$', 'invites have 256-bit hex tokens');
select is(
    (select role from workspace_members where workspace_id = current_setting('chalk_test.workspace')::uuid),
    'owner', 'workspace creation assigns the owner atomically'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
select is_empty(
    $$select id from workspaces where id = current_setting('chalk_test.workspace')::uuid$$,
    'outside accounts cannot read a workspace'
);
select throws_ok(
    $$select accept_workspace_invite(current_setting('chalk_test.invite'))$$,
    '22023', 'This invitation is unavailable for your email address.', 'invite rejects the wrong email'
);
select throws_ok(
    $$select begin_recording(current_setting('chalk_test.workspace')::uuid, 'Intruder', null, 'video/mp4', 5)$$,
    '42501', 'Join the workspace to upload a recording.', 'outside accounts cannot reserve an upload'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
select throws_ok(
    $$select accept_workspace_invite(current_setting('chalk_test.unconfirmed_invite'))$$,
    '42501', 'Sign in with the confirmed email address on the invitation.', 'invite requires email confirmation'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
select is(
    accept_workspace_invite(current_setting('chalk_test.invite')),
    current_setting('chalk_test.workspace')::uuid, 'confirmed recipient can accept the invite'
);
select throws_ok(
    $$select accept_workspace_invite(current_setting('chalk_test.invite'))$$,
    '22023', 'This invitation is unavailable for your email address.', 'invite may only be accepted once'
);
select results_eq(
    $$select role from workspace_members where workspace_id = current_setting('chalk_test.workspace')::uuid$$,
    $$values ('member'::text)$$, 'members see their own membership only'
);
select throws_ok(
    $$select list_workspace_members(current_setting('chalk_test.workspace')::uuid)$$,
    '42501', 'Only workspace owners can view the member roster.', 'member cannot read the full roster'
);
select throws_ok(
    $$select create_workspace_invite(current_setting('chalk_test.workspace')::uuid, 'invitee@chalk.test')$$,
    '42501', 'Only workspace owners can invite members.', 'member cannot invite others'
);
select throws_ok(
    $$select remove_workspace_member(current_setting('chalk_test.workspace')::uuid,
        '10000000-0000-4000-8000-000000000001')$$,
    '42501', 'Only workspace owners can remove members.', 'member cannot remove the owner'
);
select throws_ok(
    $$select begin_recording(current_setting('chalk_test.workspace')::uuid, 'Too big', null, 'video/mp4', 262144001)$$,
    '22023', 'Choose a video between 1 byte and 250 MiB.', 'upload reservation enforces the size limit'
);
select throws_ok(
    $$select begin_recording(current_setting('chalk_test.workspace')::uuid, 'Invalid', null, 'text/html', 5)$$,
    '22023', 'Choose an MP4 or WebM video.', 'upload reservation enforces the content type'
);

do $$ begin
    perform set_config('chalk_test.member_recording', begin_recording(
        current_setting('chalk_test.workspace')::uuid, 'First capture', 'Test transcript.', 'video/mp4', 5
    )::text, true);
    perform set_config('chalk_test.member_path',
        current_setting('chalk_test.workspace') || '/' || current_setting('chalk_test.member_recording') || '/video', true);
end $$;

select throws_ok(
    $$select finish_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    '22023', 'The uploaded video is missing or does not match the selected file.',
    'a reservation cannot be published with no video'
);
set local storage.operation = 'storage.tus.upload.create';
select throws_ok(
    $$insert into storage.objects (bucket_id, name) values ('recordings', 'arbitrary/path/video')$$,
    '42501', 'new row violates row-level security policy for table "objects"',
    'authenticated storage upload requires an exact reservation key'
);
set local storage.operation = 'storage.object.sign_upload_url';
select throws_ok(
    $$insert into storage.objects (bucket_id, name) values ('recordings', current_setting('chalk_test.member_path'))$$,
    '42501', 'new row violates row-level security policy for table "objects"',
    'a reservation cannot be exchanged for a signed upload URL'
);
select throws_ok(
    $$select create_recording_link(current_setting('chalk_test.member_recording')::uuid)$$,
    '22023', 'Upload the recording before creating a viewing link.', 'pending recordings cannot be shared'
);
-- These fixture rows exercise the RLS checks that the Storage API applies to object metadata.
set local storage.operation = 'storage.tus.upload.part';
select lives_ok(
    $$insert into storage.objects (bucket_id, name, metadata) values
        ('recordings', current_setting('chalk_test.member_path'), '{"mimetype":"video/mp4","size":6}')$$,
    'uploader can write the exact reserved file'
);
set local storage.operation = 'object.get_authenticated_info';
select results_eq(
    $$select name from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path')$$,
    $$select current_setting('chalk_test.member_path')$$, 'uploader can recover completed upload metadata while pending'
);
select throws_ok(
    $$select finish_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    '22023', 'The uploaded video is missing or does not match the selected file.',
    'completion checks the uploaded byte size'
);
reset role;
update storage.objects set metadata = '{"mimetype":"video/webm","size":5}'
where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path');
set local role authenticated;
select throws_ok(
    $$select finish_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    '22023', 'The uploaded video is missing or does not match the selected file.',
    'completion checks the uploaded content type'
);
reset role;
update storage.objects set metadata = '{"mimetype":"video/mp4","size":5}'
where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path');
set local role authenticated;
select lives_ok($$select finish_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    'uploader publishes a matching uploaded video');
select lives_ok($$select finish_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    'completion can safely be retried');
select is(
    (select status from recordings where id = current_setting('chalk_test.member_recording')::uuid),
    'ready', 'completed recording is ready'
);
select throws_ok(
    $$update recordings set status = 'pending' where id = current_setting('chalk_test.member_recording')::uuid$$,
    '42501', 'permission denied for table recordings', 'uploader cannot bypass recording RPCs'
);
select is_empty(
    $$with changed as (update storage.objects set user_metadata = '{"replaced":true}'
        where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path') returning id)
        select id from changed$$,
    'uploader cannot overwrite the uploaded video'
);
set local storage.allow_delete_query = 'true';
set local storage.operation = 'storage.object.delete_many';
select is_empty(
    $$with removed as (delete from storage.objects where bucket_id = 'recordings'
        and name = current_setting('chalk_test.member_path') returning id) select id from removed$$,
    'an uploader cannot bypass the recording cleanup worker'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select results_eq(
    $$select email, role from list_workspace_members(current_setting('chalk_test.workspace')::uuid)$$,
    $$values ('owner@chalk.test'::text, 'owner'::text), ('member@chalk.test'::text, 'member'::text)$$,
    'owner can view the workspace roster'
);
select throws_ok(
    $$select remove_workspace_member(current_setting('chalk_test.workspace')::uuid,
        '10000000-0000-4000-8000-000000000001')$$,
    '22023', 'The workspace owner cannot be removed.', 'owner cannot remove the workspace owner'
);

do $$ begin
    perform set_config('chalk_test.owner_recording', begin_recording(
        current_setting('chalk_test.workspace')::uuid, 'Second capture', null, 'video/webm', 4
    )::text, true);
    perform set_config('chalk_test.owner_path',
        current_setting('chalk_test.workspace') || '/' || current_setting('chalk_test.owner_recording') || '/video', true);
end $$;
set local storage.operation = 'storage.object.upload';
select lives_ok(
    $$insert into storage.objects (bucket_id, name, metadata) values
        ('recordings', current_setting('chalk_test.owner_path'), '{"mimetype":"video/webm","size":4}')$$,
    'owner can upload WebM'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
select is_empty(
    $$select id from recordings where id = current_setting('chalk_test.owner_recording')::uuid$$,
    'member cannot read another uploader’s pending recording metadata'
);
set local storage.operation = 'object.get_authenticated_info';
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.owner_path')$$,
    'member cannot read another uploader’s pending video'
);
set local storage.operation = 'storage.object.upload';
select throws_ok(
    $$insert into storage.objects (bucket_id, name) values ('recordings', current_setting('chalk_test.owner_path'))$$,
    '42501', 'new row violates row-level security policy for table "objects"',
    'member cannot upload in another member’s reserved key'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select lives_ok($$select finish_recording(current_setting('chalk_test.owner_recording')::uuid)$$, 'owner publishes WebM');
select is(
    (select has_share_link from recordings where id = current_setting('chalk_test.owner_recording')::uuid),
    false, 'ready recordings are private by default'
);
do $$ begin
    perform set_config('chalk_test.first_link',
        create_recording_link(current_setting('chalk_test.owner_recording')::uuid), true);
    perform set_config('chalk_test.link', create_recording_link(current_setting('chalk_test.owner_recording')::uuid), true);
end $$;
select is(
    (select has_share_link from recordings where id = current_setting('chalk_test.owner_recording')::uuid),
    true, 'creating a share link sets the active-link marker'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
set local storage.allow_delete_query = 'true';
set local storage.operation = 'object.get_authenticated_info';
select results_eq(
    $$select name from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.owner_path')$$,
    $$select current_setting('chalk_test.owner_path')$$, 'team member can read ready video metadata'
);
set local storage.operation = 'storage.object.sign';
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.owner_path')$$,
    'team member cannot sign a ready video'
);
set local storage.operation = 'storage.object.sign_many';
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path')$$,
    'uploader cannot batch-sign their own ready video'
);
set local storage.operation = 'storage.object.get_authenticated';
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.owner_path')$$,
    'authenticated downloads require the playback URL'
);
select throws_ok(
    $$select revoke_recording_link(current_setting('chalk_test.owner_recording')::uuid)$$,
    '42501', 'Recording unavailable.', 'an ordinary workspace member cannot manage another uploader’s link'
);
set local storage.operation = 'storage.object.delete_many';
select is_empty(
    $$with removed as (delete from storage.objects where bucket_id = 'recordings'
        and name = current_setting('chalk_test.owner_path') returning id) select id from removed$$,
    'ordinary member cannot delete another uploader’s ready video'
);
select throws_ok(
    $$select resolve_recording_link(current_setting('chalk_test.link'))$$,
    '42501', 'permission denied for function resolve_recording_link', 'authenticated client cannot resolve guest links'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
set local storage.operation = 'object.get_authenticated_info';
select is_empty(
    $$select id from recordings where id = current_setting('chalk_test.owner_recording')::uuid$$,
    'outsider cannot read ready metadata even with a recording ID'
);
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.owner_path')$$,
    'outsider cannot read ready video even with its storage key'
);
select throws_ok(
    $$select delete_recording(current_setting('chalk_test.owner_recording')::uuid)$$,
    '42501', 'Recording unavailable.', 'outsider cannot delete a ready recording'
);

set local role anon;
select throws_ok(
    $$select resolve_recording_link(current_setting('chalk_test.link'))$$,
    '42501', 'permission denied for function resolve_recording_link', 'anonymous client cannot resolve guest links'
);
select throws_ok(
    $$select id from recordings$$,
    '42501', 'permission denied for table recordings', 'anonymous client cannot read recording metadata'
);

set local role service_role;
select is_empty($$select title from resolve_recording_link(current_setting('chalk_test.first_link'))$$,
    'rotating a viewing link invalidates the previous token');
select results_eq(
    $$select * from resolve_recording_link(current_setting('chalk_test.link'))$$,
    $$select 'Second capture'::text, null::text, current_setting('chalk_test.owner_path')$$,
    'service role alone can resolve current guest link metadata'
);

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select lives_ok($$select revoke_recording_link(current_setting('chalk_test.owner_recording')::uuid)$$,
    'owner can revoke a viewing link');
select is(
    (select has_share_link from recordings where id = current_setting('chalk_test.owner_recording')::uuid),
    false, 'revoking a share link clears the active-link marker'
);
select lives_ok(
    $$select remove_workspace_member(current_setting('chalk_test.workspace')::uuid,
        '10000000-0000-4000-8000-000000000002')$$,
    'owner can remove an ordinary workspace member'
);

set local role service_role;
select is_empty($$select title from resolve_recording_link(current_setting('chalk_test.link'))$$,
    'revoked viewing link is unavailable');

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002';
select is_empty(
    $$select id from recordings where id = current_setting('chalk_test.member_recording')::uuid$$,
    'removed member loses access even to a video they uploaded to the workspace'
);
select is_empty(
    $$select id from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.member_path')$$,
    'removed member loses storage access to a video they uploaded to the workspace'
);

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
set local storage.operation = 'storage.object.delete_many';
select is_empty(
    $$with removed as (delete from storage.objects where bucket_id = 'recordings'
        and name = current_setting('chalk_test.member_path') returning name) select name from removed$$,
    'an owner cannot bypass the recording cleanup worker'
);
select lives_ok($$select delete_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    'owner can immediately hide a recording uploaded by another member');
select is_empty(
    $$select id from recordings where id = current_setting('chalk_test.member_recording')::uuid$$,
    'deleted recording is unavailable before the cleanup sweep'
);
select lives_ok($$select delete_recording(current_setting('chalk_test.member_recording')::uuid)$$,
    'deletion can safely be retried');

select * from finish();
rollback;
