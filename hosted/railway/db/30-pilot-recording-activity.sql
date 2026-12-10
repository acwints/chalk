ALTER TABLE public.recordings
    ADD COLUMN first_shared_at timestamptz,
    ADD COLUMN first_guest_played_at timestamptz;
