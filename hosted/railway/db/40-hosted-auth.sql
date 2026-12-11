create unique index "account_google_identity_idx" on "account" ("accountId")
    where "providerId" = 'google';
create unique index "account_google_user_idx" on "account" ("userId")
    where "providerId" = 'google';

create table "deviceCode" (
    "id" text not null primary key,
    "deviceCode" text not null unique,
    "userCode" text not null unique,
    "userId" text references "user" ("id") on delete cascade,
    "expiresAt" timestamptz not null,
    "status" text not null,
    "lastPolledAt" timestamptz,
    "pollingInterval" integer,
    "clientId" text,
    "scope" text
);

create index "deviceCode_expiresAt_idx" on "deviceCode" ("expiresAt");
