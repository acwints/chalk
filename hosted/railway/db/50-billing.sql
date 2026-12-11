-- Every workspace gets a seven-day trial. Workspaces from the pilot start theirs when this runs.
alter table public.workspaces
    add column trial_ends_at timestamptz not null default now() + interval '7 days',
    add column stripe_customer_id text unique,
    add column stripe_subscription_id text unique,
    add column subscription_status text,
    add column seats integer not null default 1 check (seats between 1 and 1000),
    add column paid_through timestamptz;

alter table public.recordings
    drop constraint recordings_byte_size_check,
    add constraint recordings_byte_size_check check (byte_size between 1 and 1073741824),
    add column share_token_sealed bytea,
    add column view_count integer not null default 0,
    add column last_viewed_at timestamptz,
    add column duration_seconds real check (duration_seconds > 0),
    add column has_poster boolean not null default false;
