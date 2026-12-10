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

Open [the app](http://localhost:5173) and retrieve email sign-in codes in [local Mailpit](http://127.0.0.1:55434). Workspace owners can copy an email-bound invitation link from **Manage members**. Upload an MP4 or WebM up to 250 MiB, with an optional TXT transcript. Team members can watch in the workspace. The workspace owner or uploader can create an external viewer link from **Share**. Anyone with that link can watch the video and read the accompanying transcript. Link revocation and member removal block new playback authorizations. Previously issued video URLs can keep working for up to 10 minutes.

## Verify

```sh
npm run build
supabase test db
node scripts/smoke.mjs
```

The smoke test requires FFmpeg. It uses local Mailpit to sign in three test accounts, verifies that outsiders cannot read the workspace or media, uploads a video, checks range requests, and tests link revocation and deletion. Its test users and workspaces are kept in the local database.

## External pilot

For an external pilot, configure a Supabase project with the migrations and the `view-recording` Edge Function. Keep the recordings bucket private. Configure the project site URL, a custom SMTP sender and the confirmation and magic link templates to use the [email code template](supabase/templates/sign-in.html). Set up an approved pilot account list and a project storage limit that supports 250 MiB files. Build the web app with the project URL and publishable key, and serve `dist/` over HTTPS. The optional `VITE_STORAGE_URL` sets the direct Storage origin for resumable uploads.

See the [product plan](../HOSTED_PLAN.md) for paid seats, storage allowances, hosted data export and retention, and native timed subtitle exports.
