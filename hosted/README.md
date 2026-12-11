# Arrowclip Hosted

Vercel serves the public site at `/` and the workspace at `/app/` on `arrowclip.com`. Requests under `/api/` go to the Arrowclip Node service on Railway. Better Auth handles Google sign-in, email codes, and Mac authorization in Railway Postgres. Browsers upload and play videos directly from the private Railway bucket using short-lived signed URLs.

## Run locally

Use Node.js 24, npm, and Docker. From this directory:

```sh
npm ci
docker compose -f railway/compose.yaml up -d --wait
node scripts/local-bucket.mjs
cp .env.example .env.local
```

Replace the example `BETTER_AUTH_SECRET` with a random secret of at least 32 characters before sharing this configuration. Run `npm run api` and `npm run dev` in separate terminals. Open [the workspace](http://127.0.0.1:5173/app/) and retrieve the sign-in code in [Mailpit](http://127.0.0.1:55434). Use `127.0.0.1` consistently so session origin and bucket CORS match.

Workspaces accept MP4 and WebM recordings up to 1 GiB. A workspace has 5 GiB of storage during its trial and 25 GiB per paid seat after it subscribes. Interrupted uploads can retry the missing parts. Owners can invite members by email. Revoking a link, removing a member, or deleting a recording blocks new playback authorizations. Media URLs already issued expire within 10 minutes.

## Verify

```sh
npm run build
node scripts/smoke.mjs
CHALK_SMOKE_API_URL=http://127.0.0.1:5173 node scripts/smoke.mjs
node --env-file=.env.local scripts/auth-smoke.mjs
```

The smoke test uses FFmpeg and the local services to check real email-code sign-in, tenant permissions, interrupted multipart uploads, signed range playback, pilot activity, link revocation, and quota accounting. The auth smoke test starts its own local API on port 55440 and uses a signed fixture to verify Google signup, account linking, and one-time Mac authorization.

## Trial and billing

Each workspace gets a 7-day trial with no card. After that it needs a subscription at $7.95 per seat per month. A workspace whose trial has ended is paused: uploads, new viewing links, and guest playback return 402, while members can still watch and download. One person's workspaces share a single trial.

Billing is enforced only when `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET` are all set on the API. Without them every workspace is open and the Billing tab says nothing is charged. `STRIPE_PRICE_ID` is a recurring monthly per-unit price. Point a Stripe webhook at `/api/stripe/webhook` for `customer.subscription.*`, `checkout.session.completed`, and `invoice.*` events. `STRIPE_PORTAL_CONFIGURATION` optionally selects a billing portal configuration; enable quantity changes in it so owners can add and remove seats.

```sh
node --env-file=.env.local scripts/billing-smoke.mjs
```

The billing smoke test starts its own API on port 55441 with a stubbed Stripe and checks the trial, checkout, paused access, seat limits, webhook signatures, out-of-order events, cancellation, and the portal.

## Pilot activity

Run [the read-only pilot query](railway/pilot-report.sql) in PostgreSQL to see when a workspace first had playback start through an unlisted link and whether it shared another recording within the following seven days. Loading the page or authorizing a video URL does not count as playback. The signal excludes a signed-in uploader previewing their own link. It cannot distinguish an anonymous uploader preview from another viewer. Only first timestamps are stored, with no visitor identifiers. Deleting the recording removes its metrics, and shares from before this pilot have no historical share timestamp.

## Deploy on Railway and Vercel

1. Create a Railway project with PostgreSQL and a private Railway Bucket. Add an API service from this directory, set `RAILWAY_DOCKERFILE_PATH=railway/Dockerfile`, and configure `/healthz` as its health check. Set `DATABASE_URL` from Railway Postgres's private connection string. Reference the bucket variables in the service using `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`. Postgres migrations apply at API startup.
2. In the API service, set a random `BETTER_AUTH_SECRET` and set `BETTER_AUTH_URL=https://arrowclip.com`. Create an OAuth web client for Arrowclip in Google Cloud with `https://arrowclip.com/api/auth/callback/google` as the authorized redirect URI. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on Railway. Publish the Google consent screen before opening signup to the public. Google sign-in accepts verified Gmail and Google Workspace accounts and links matching verified Arrowclip accounts. To allow email-code sign-in, set `RESEND_API_KEY` and `CHALK_FROM_EMAIL` with a verified sender. `CHALK_ALLOWED_EMAILS` restricts email codes to the comma-separated pilot list when configured. [Google provider setup](https://better-auth.com/docs/authentication/google)
3. Configure the Vercel project with the `hosted` root, the Vite preset, and `CHALK_API_ORIGIN` set to the public HTTPS origin of the Railway API. The build serves the site, workspace, and `/privacy/`, which is the privacy policy URL for the Google consent screen. Allow `https://arrowclip.com` in the bucket's Browser access (CORS) rule for `PUT`, `GET`, and `HEAD`. Keep the `chalk-rose.vercel.app` redirect for existing workspace invitations and viewing links. Viewing links are `/v/<token>`. Vercel sends link-preview crawlers on that path to the API's `/api/share/<token>/card`, which returns the recording's title and thumbnail, and sends everyone else to the workspace app. Links in the older `/app/#watch=<token>` form still work. [Vercel rewrites](https://vercel.com/docs/routing/rewrites) · [Railway browser uploads](https://docs.railway.com/storage-buckets/uploading-serving)
4. The production API checks for expired Mac authorization requests, abandoned uploads, and deleted recordings every 15 minutes. It retains the storage reservation until bucket cleanup succeeds. Run the same image with `CHALK_SERVICE_MODE=cleanup` for a one-shot cleanup.

See the [product plan](../HOSTED_PLAN.md) for paid seats, data export and retention, and timed subtitle exports.
