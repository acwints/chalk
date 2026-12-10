alter policy "Members read visible workspace recording videos"
on storage.objects
using (
    bucket_id = 'recordings'
    and storage.allow_any_operation(array['object.get_authenticated_info', 'storage.object.delete_many'])
    and exists (select 1 from public.recordings r where r.object_path = objects.name)
);

alter policy "Members upload their reserved recording video"
on storage.objects
with check (
    bucket_id = 'recordings'
    and storage.allow_any_operation(array['storage.object.upload', 'storage.tus.upload.create', 'storage.tus.upload.part'])
    and chalk_private.may_upload_recording(name)
);
