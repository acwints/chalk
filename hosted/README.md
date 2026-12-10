# Arrowclip Hosted

Vercel serves the public site at `/` and the workspace at `/app/` on `arrowclip.com`. Requests under `/api/` go to the Arrowclip Node service on Railway. Better Auth handles email codes and sessions in Railway Postgres. Browsers upload and play videos directly from the private Railway bucket using short-lived signed URLs.

## Run locally

Use Node.js 24, npm, and Docker. From this directory:

```sh
npm ci
docker compose -f railway/compose.yaml up -d --wait
node scripts/local-bucket.mjs
cp .env.example .env.local
```

Replace the example `BETTER_AUTH_SECRET` with a random secret of at least 32 characters before sharing this configuration. Run `npm run api` and `npm run dev` in separate terminals. Open [the workspace](http://127.0.0.1:5173/app/) and retrieve the sign-in code in [Mailpit](http://127.0.0.1:55434). Use `127.0.0.1` consistently so session origin and bucket CORS match.

The pilot supports MP4 and WebM recordings up to 250 MiB and a 5 GiB workspace allowance. Interrupted uploads can retry the missing parts. Owners can invite members by email. Revoking a link, removing a member, or deleting a recording blocks new playback authorizations. Media URLs already issued expire within 10 minutes.

## Verify

```sh
npm run build
node scripts/smoke.mjs
CHALK_SMOKE_API_URL=http://127.0.0.1:5173 node scripts/smoke.mjs
```

The smoke test uses FFmpeg and the local services to check real email-code sign-in, tenant permissions, interrupted multipart uploads, signed range playback, pilot activity, link revocation, and quota accounting.

## Pilot activity

Run [the read-only pilot query](railway/pilot-report.sql) in PostgreSQL to see when a workspace first had playback start through an unlisted link and whether it shared another recording within the following seven days. Loading the page or authorizing a video URL does not count as playback. The signal excludes a signed-in uploader previewing their own link. It cannot distinguish an anonymous uploader preview from another viewer. Only first timestamps are stored, with no visitor identifiers. Deleting the recording removes its metrics, and shares from before this pilot have no historical share timestamp.

## Deploy on Railway and Vercel

1. Create a Railway project with PostgreSQL and a private Railway Bucket. Add an API service from this directory, set `RAILWAY_DOCKERFILE_PATH=railway/Dockerfile`, and configure `/healthz` as its health check. Set `DATABASE_URL` from Railway Postgres's private connection string. Reference the bucket variables in the service using `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`. Postgres migrations apply at API startup.
2. In the API service, set a random `BETTER_AUTH_SECRET` and set `BETTER_AUTH_URL=https://arrowclip.com`. Use `RESEND_API_KEY` and `CHALK_FROM_EMAIL` with an existing Resend account and a verified sender. Set `CHALK_ALLOWED_EMAILS` to a comma-separated pilot list. Session cookies stay on the canonical origin.
3. Configure the Vercel project with the `hosted` root, the Vite preset, and `CHALK_API_ORIGIN` set to the public HTTPS origin of the Railway API. The build writes `dist/index.html` and `dist/app/index.html`. Allow `https://arrowclip.com` in the bucket's Browser access (CORS) rule for `PUT`, `GET`, and `HEAD`. Keep the `chalk-rose.vercel.app` redirect for existing workspace invitations and viewing links. [Vercel rewrites](https://vercel.com/docs/routing/rewrites) · [Railway browser uploads](https://docs.railway.com/storage-buckets/uploading-serving)
4. The production API checks for abandoned uploads and deleted recordings every 15 minutes. It retains the storage reservation until bucket cleanup succeeds. Run the same image with `CHALK_SERVICE_MODE=cleanup` for a one-shot cleanup.

See the [product plan](../HOSTED_PLAN.md) for paid seats, data export and retention, and timed subtitle exports.
