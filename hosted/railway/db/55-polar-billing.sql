-- Switch billing columns from unused Stripe placeholders to Polar.
alter table public.workspaces
    drop column if exists stripe_customer_id,
    drop column if exists stripe_subscription_id,
    add column if not exists polar_customer_id text,
    add column if not exists polar_subscription_id text unique;
