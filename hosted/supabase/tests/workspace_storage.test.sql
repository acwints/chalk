begin;
create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at) values
    ('20000000-0000-4000-8000-000000000001', 'usage-owner@chalk.test', now()),
    ('20000000-0000-4000-8000-000000000002', 'usage-outsider@chalk.test', now());

set local role authenticated;
set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000001';
do $$ begin
    perform set_config('chalk_test.quota_workspace', create_workspace('Storage testing')::text, true);
    perform set_config('chalk_test.other_workspace', create_workspace('Separate storage')::text, true);
end $$;
select is(
    (select limit_bytes from workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)),
    5368709120::bigint, 'new workspaces receive the 5 GiB pilot quota'
);
reset role;
update workspaces set storage_limit_bytes = 262144005 where id = current_setting('chalk_test.quota_workspace')::uuid;

set local role authenticated;
do $$ begin
    perform set_config('chalk_test.ready_recording', begin_recording(
        current_setting('chalk_test.quota_workspace')::uuid, 'Ready capture', null, 'video/mp4', 5
    )::text, true);
end $$;
select results_eq(
    $$select stored_bytes, reserved_bytes, used_bytes, limit_bytes
        from workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)$$,
    $$values (0::bigint, 262144000::bigint, 262144000::bigint, 262144005::bigint)$$,
    'pending media is charged at the bucket cap before actual bytes are verified'
);
select throws_ok(
    $$select begin_recording(current_setting('chalk_test.quota_workspace')::uuid, 'Over quota', null, 'video/mp4', 5)$$,
    '22023', 'A new upload needs 250 MiB of free workspace storage. Finish any incomplete uploads or delete a recording and retry after cleanup.',
    'pending reservations count toward the workspace quota'
);
select lives_ok(
    $$select begin_recording(current_setting('chalk_test.other_workspace')::uuid, 'Separate capture', null, 'video/mp4', 5)$$,
    'reservations do not consume other workspaces’ quotas'
);
select throws_ok(
    $$select claim_recording_cleanup()$$,
    '42501', 'permission denied for function claim_recording_cleanup', 'members cannot claim cleanup jobs'
);
select throws_ok(
    $$select finish_recording_cleanup(array[current_setting('chalk_test.ready_recording')::uuid])$$,
    '42501', 'permission denied for function finish_recording_cleanup', 'members cannot finish cleanup jobs'
);

set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000002';
select throws_ok(
    $$select workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)$$,
    '42501', 'Workspace unavailable.', 'outsiders cannot read workspace usage'
);
set local request.jwt.claim.sub = '20000000-0000-4000-8000-000000000001';
set local storage.operation = 'storage.tus.upload.part';
insert into storage.objects (bucket_id, name, metadata) values (
    'recordings',
    current_setting('chalk_test.quota_workspace') || '/' || current_setting('chalk_test.ready_recording') || '/video',
    '{"mimetype":"video/mp4","size":5}'
);
select lives_ok($$select finish_recording(current_setting('chalk_test.ready_recording')::uuid)$$,
    'a real storage object can be published');
select results_eq(
    $$select stored_bytes, reserved_bytes, used_bytes
        from workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)$$,
    $$values (5::bigint, 0::bigint, 5::bigint)$$,
    'a finished recording charges its verified bytes'
);
do $$ begin
    perform set_config('chalk_test.expired_recording', begin_recording(
        current_setting('chalk_test.quota_workspace')::uuid, 'Abandoned capture', null, 'video/mp4', 5
    )::text, true);
    perform set_config('chalk_test.expired_path',
        current_setting('chalk_test.quota_workspace') || '/' || current_setting('chalk_test.expired_recording') || '/video', true);
end $$;
reset role;
update recordings set created_at = now() - interval '73 hours' where id = current_setting('chalk_test.ready_recording')::uuid;
update recordings set created_at = now() - interval '25 hours' where id = current_setting('chalk_test.expired_recording')::uuid;
set local role authenticated;
select throws_ok(
    $$insert into storage.objects (bucket_id, name) values ('recordings', current_setting('chalk_test.expired_path'))$$,
    '42501', 'new row violates row-level security policy for table "objects"',
    'a pending upload stops accepting new chunks after 24 hours'
);
set local role service_role;
select is_empty($$select id from claim_recording_cleanup()$$, 'the upload drains before cleanup and ready media is retained');

reset role;
update recordings set created_at = now() - interval '73 hours' where id = current_setting('chalk_test.expired_recording')::uuid;
-- Simulate an object written by Storage before the uploader abandoned its recording.
insert into storage.objects (bucket_id, name, metadata) values
    ('recordings', current_setting('chalk_test.expired_path'), '{"mimetype":"video/mp4","size":5}');
set local role service_role;
select results_eq(
    $$select id, object_path from claim_recording_cleanup()$$,
    $$select current_setting('chalk_test.expired_recording')::uuid, current_setting('chalk_test.expired_path')$$,
    'only the expired pending recording is claimed'
);
select is_empty($$select id from claim_recording_cleanup()$$, 'a concurrent worker cannot claim the same lease');
select is(
    finish_recording_cleanup(array[current_setting('chalk_test.expired_recording')::uuid]), 0::bigint,
    'a claim cannot remove metadata while the object is still stored'
);
set local role authenticated;
select throws_ok(
    $$select finish_recording(current_setting('chalk_test.expired_recording')::uuid)$$,
    '22023', 'This upload has expired. Start a new upload.', 'cleanup claim prevents late publication'
);

reset role;
update recordings set cleanup_claimed_at = now() - interval '16 minutes'
where id = current_setting('chalk_test.expired_recording')::uuid;
set local role service_role;
select results_eq(
    $$select id from claim_recording_cleanup()$$,
    $$select current_setting('chalk_test.expired_recording')::uuid$$,
    'a failed cleanup lease can be retried'
);
-- The real cleanup uses Storage.remove(), not SQL. Tests use metadata-only fixture objects.
reset role;
set local storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'recordings' and name = current_setting('chalk_test.expired_path');
set local role service_role;
select is(
    finish_recording_cleanup(array[current_setting('chalk_test.expired_recording')::uuid,
        current_setting('chalk_test.ready_recording')::uuid]), 1::bigint,
    'cleanup releases the abandoned recording and ignores the ready one'
);
select is(
    finish_recording_cleanup(array[current_setting('chalk_test.expired_recording')::uuid]), 0::bigint,
    'repeating cleanup after success is safe'
);

set local role authenticated;
select results_eq(
    $$select stored_bytes, reserved_bytes, used_bytes
        from workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)$$,
    $$values (5::bigint, 0::bigint, 5::bigint)$$,
    'successful cleanup returns the reservation to the workspace'
);

select lives_ok($$select delete_recording(current_setting('chalk_test.ready_recording')::uuid)$$,
    'explicit deletion hides a recording before its asset is collected');
select is_empty(
    $$select id from recordings where id = current_setting('chalk_test.ready_recording')::uuid$$,
    'discarded recording is no longer visible to the owner'
);
select results_eq(
    $$select stored_bytes, reserved_bytes, used_bytes
        from workspace_storage_usage(current_setting('chalk_test.quota_workspace')::uuid)$$,
    $$values (0::bigint, 5::bigint, 5::bigint)$$,
    'deleting ready media reserves only its verified size while it drains'
);
set local role service_role;
select is_empty($$select id from claim_recording_cleanup()$$, 'recent discards wait for in-flight uploads to drain');
reset role;
update recordings set discarded_at = now() - interval '61 minutes' where id = current_setting('chalk_test.ready_recording')::uuid;
set local role service_role;
select results_eq(
    $$select id from claim_recording_cleanup()$$,
    $$select current_setting('chalk_test.ready_recording')::uuid$$,
    'explicit deletions are eligible after quarantine'
);
select is(
    finish_recording_cleanup(array[current_setting('chalk_test.ready_recording')::uuid]), 0::bigint,
    'cleanup retains a discarded recording while the asset is still stored'
);
reset role;
delete from storage.objects where bucket_id = 'recordings'
    and name = current_setting('chalk_test.quota_workspace') || '/' || current_setting('chalk_test.ready_recording') || '/video';
set local role service_role;
select is(
    finish_recording_cleanup(array[current_setting('chalk_test.ready_recording')::uuid]), 1::bigint,
    'cleanup collects discarded metadata'
);
select * from finish();
rollback;
