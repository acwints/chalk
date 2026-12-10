# Chalk Hosted

## Product

Price Chalk Hosted at **US$7.95 per workspace seat per month**. A solo creator can use a one-seat workspace. The desktop recorder stays free, with local files, clipboard sharing and on-device macOS captions. The subscription pays for a shared video library, access controls and browser playback.

- **Teams** record walkthroughs, feedback and demos with Chalk’s on-screen drawing, then share a link people can watch in a browser. Workspace recordings stay with the team when an uploader leaves.
- **Creators** see captions while recording on macOS and leave with a captioned MP4 they can post. Give them timed SRT and WebVTT exports for editors and platforms, plus a hosted video link when a file is inconvenient.

Loom lists Business at $18 per user per month. It offers captions and SRT downloads, and its downloaded MP4 excludes closed captions. Tella supports both burned-in captions and caption-file export. The product hypothesis is that Chalk can win on a shorter workflow from recording with live, on-device captions to a ready-to-post file or a team link. [Loom pricing](https://www.loom.com/pricing), [Loom captions](https://support.atlassian.com/loom/docs/loom-video-transcription-and-closed-captions/), [Loom MP4 downloads](https://support.atlassian.com/loom/docs/download-your-loom-video/), [Tella caption exports](https://www.tella.com/edit-with-ai/add-captions-to-video)

## Workspace and billing

| Access | What they can do | Seat |
| --- | --- | --- |
| Owner | Manage billing and members, upload, watch, and manage all workspace recordings | Paid |
| Member | Upload, watch workspace recordings, and manage their own recordings and share links | Paid |
| Link viewer | Watch the specific recording while its link is active | Free |

One subscription per workspace, with a one-seat minimum. The owner chooses and prepays for seat capacity. Show the quantity and monthly subtotal before they buy more seats. Send invites only when capacity is available and verify capacity again when an invite is accepted. Pending invitations and link viewers carry no additional charge. Member removal ends workspace access and frees the seat for reuse. The owner can schedule unused seats to be removed at renewal. A sole owner transfers ownership or closes the workspace before leaving. One seat is $7.95 per month and five seats are $39.75 per month before tax.

Use Stripe Checkout and the Stripe billing portal. Apply verified subscription events idempotently and reconcile paid capacity on the server before granting seats. At the end of paid access, pause uploads and external playback. Give the owner 30 days for export or reactivation, then remove hosted assets according to the published retention policy.

## Recording and sharing

1. Record locally and choose which MP4 or WebM to upload in the browser. A creator can also select the `transcript.txt` file. Keep capture-window titles, app identifiers, contact sheets and separate audio local by default. Preserve the current recording folder contract and its completion marker. [RecordingStore.swift](Sources/ChalkCore/RecordingStore.swift)
2. Open the recording from the workspace library to play, seek and read its transcript if it has one. Live captions baked into the macOS video are visible in playback. Add toggleable closed captions and transcript seeking when timed caption files are available. Leave the optional caption track off by default on videos with visible captions.
3. Restrict new recordings to workspace members. An owner or uploader can create and revoke an unlisted link for outside viewers. The sharing control explains that the uploaded transcript is visible alongside the video to anyone with the active link. Keep other recordings and workspace details behind membership.
4. Authorize video, caption and transcript access on the server. Use private media storage, short-lived access and range playback. Revoke access for new requests when a link is disabled, a recording is deleted or a member is removed, and bound already-issued media access by its expiry. Clean up abandoned uploads and keep incomplete recordings out of the library.

## Rollout

| Milestone | Deliverable | Exit test |
| --- | --- | --- |
| First slice | Email-code sign-in, workspace library and member management, private storage, resumable MP4 or WebM uploads with optional transcripts, recording deletion and revocable unlisted playback | Upload a test clip, play and seek it, open the link in a separate session, and verify a revoked link loses access and a separate workspace cannot fetch any asset |
| Invite-only beta | Production hosting, usage monitoring, workspace quotas, abandoned upload cleanup and owner export | Play and seek native macOS and Windows captures in target browsers. Verify paused and interrupted uploads, quota enforcement, cleanup and export |
| Creator workflow | Save timed captions from macOS speech recognition, add SRT and WebVTT exports, and preview the captioned file and share page | Check cue alignment against recorded audio after starting and stopping, including silence, final words and recordings with captions unavailable. Import SRT into an editor and test WebVTT in the player |
| Paid launch | $7.95 seat subscription, checkout, billing portal, subscription state, seat changes, and data retention controls | In payment test mode, verify one and five seats, duplicate and out-of-order payment events, failed payment, seat removal, cancellation, export and reactivation. Test local recording and clipboard sharing while offline |

For an external pilot, configure Supabase Auth with a custom mail sender and set the project and private bucket upload limits to support 250 MiB. Supabase’s built-in sender is limited to project team addresses, and its Free plan caps uploads at 50 MB. Use resumable uploads during the beta to support progress and recover from network interruptions. [Supabase Auth email](https://supabase.com/docs/guides/auth/auth-smtp), [Supabase Storage limits](https://supabase.com/docs/guides/storage/uploads/file-limits), [Supabase resumable uploads](https://supabase.com/docs/guides/storage/uploads/resumable-uploads)

Start the pilot with a 250 MiB limit per video. Chalk’s configured macOS bitrate is roughly 42 MB per minute with audio, or about six minutes per file at that limit. Measure upload success, time from stop to first successful share, storage and playback cost per seat, repeat workspace sharing and caption exports with pilot teams and creators before setting paid limits. Block new uploads when a workspace is over quota and let members manage their existing library. Surface the size and storage allowance where an upload can exceed it. [ScreenRecorder.swift](Sources/Chalk/ScreenRecorder.swift)

After the beta, prioritize a desktop **Share to Chalk** action if selecting files in the browser slows repeat sharing. Prioritize caption correction and style controls if creators are taking the exported file through another editor for those changes. Windows can start with video uploads. Live caption support on Windows is a separate milestone.
