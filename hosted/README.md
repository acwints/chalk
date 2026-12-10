# Chalk Hosted local beta

Run from this directory with Node.js 22.12 or later, the Supabase CLI, and Docker.

```sh
npm ci
supabase start
cp .env.example .env.local
```

Set `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local` to the local publishable key shown by `supabase status`. The Vite variables are public browser configuration. Keep the Supabase secret and service-role keys on the server.

```sh
npm run dev
```

Open the [public site](http://localhost:5173/) or the [workspace app](http://localhost:5173/app/). Retrieve local sign-in codes in [Mailpit](http://127.0.0.1:55434). Workspace owners can copy an email-bound invitation link from **Manage members**. Upload an MP4 or WebM up to 250 MiB, with an optional TXT transcript. The workspace has a 5 GiB pilot quota. Each pending upload reserves 250 MiB until the server verifies its actual size.

The workspace owner or uploader can create an external viewer link from **Share**. Anyone with that link can watch the video and read the included transcript. Link revocation, member removal, and deletion block new playback authorizations. Previously issued media URLs expire within 10 minutes. Deleted files become eligible for physical cleanup after one hour.

## Verify

```sh
npm run build
supabase test db
node scripts/smoke.mjs
```

The smoke test requires FFmpeg. It uses local Mailpit to sign in three test accounts, verifies that outsiders cannot read the workspace or media, uploads a video, checks range requests, and tests link revocation and deletion. Its test users and workspaces are kept in the local database.

## Railway and Vercel pilot

1. Set up a dedicated Railway project with self-hosted Supabase for Auth, Postgres, and private Storage. Use persistent Railway volumes for Postgres and file-backed Storage. The local suite uses Storage v1.70.3. Set `UPLOAD_FILE_SIZE_LIMIT=262144000` on Storage and keep the `recordings` bucket private. Keep the database and admin services on Railway's private network for runtime traffic. Apply the [migrations](supabase/migrations/) after Auth and Storage initialize. The local Supabase CLI supports `supabase db push --db-url "$CHALK_DATABASE_URL" --dry-run` to check the target before applying with the same command without `--dry-run`. [Railway Supabase setup](https://railway.com/guides/supabase) · [Supabase migration CLI](https://supabase.com/docs/reference/cli/supabase-db-remote)
2. Add the Chalk API service in Railway with service root `/hosted` and `RAILWAY_DOCKERFILE_PATH=railway/Dockerfile`. Set `SUPABASE_URL` to the Supabase gateway, `SUPABASE_ANON_KEY` to its public key, and `SUPABASE_SERVICE_ROLE_KEY` to its server key. Set a separate random `CHALK_CLEANUP_SECRET` of at least 32 characters. Set the readiness check to `/healthz` and generate a public HTTPS domain for the API service. [Railway Dockerfiles](https://docs.railway.com/builds/dockerfiles)
3. Configure Vercel with project root `hosted` and the Vite framework. The build writes the public site to `dist/index.html` and the workspace to `dist/app/index.html`. Set `VITE_SUPABASE_URL` to the public Railway Supabase gateway, `VITE_SUPABASE_PUBLISHABLE_KEY` to the gateway's public key, and `VITE_CHALK_API_URL` to the public Railway Chalk API. The optional `VITE_STORAGE_URL` supplies a separate public origin for resumable Storage uploads. Video bytes travel between the browser and Storage. [Vercel project roots](https://vercel.com/docs/monorepos)
4. Configure GoTrue's site URL to the Vercel origin and connect an SMTP sender. Railway requires Pro or higher for outbound SMTP. Set `GOTRUE_MAILER_TEMPLATES_CONFIRMATION` and `GOTRUE_MAILER_TEMPLATES_MAGIC_LINK` to the Chalk API's `/auth/sign-in-template` URL. Use an approved pilot account list and disable self-service registration in GoTrue. [Railway email delivery](https://docs.railway.com/networking/outbound-networking#email-delivery) · [Supabase self-hosted email templates](https://supabase.com/docs/guides/self-hosting/custom-email-templates)
5. Configure a Railway Cron service on `*/15 * * * *` with the same image and variables as the API. Set `CHALK_SERVICE_MODE=cleanup` on the cron service. Each run reclaims up to 50 abandoned uploads or deleted files and then exits. A transient failure can be retried after the 15-minute claim lease. Verify upload resume, private and guest playback, and cleanup on the deployed stack before inviting users. [Railway Cron](https://docs.railway.com/cron-jobs)

See the [product plan](../HOSTED_PLAN.md) for paid seats, storage allowances, hosted data export and retention, and native timed subtitle exports.
