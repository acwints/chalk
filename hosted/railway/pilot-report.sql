WITH first_playback AS (
    SELECT DISTINCT ON (workspace_id) workspace_id, id, first_guest_played_at
    FROM public.recordings
    WHERE first_guest_played_at IS NOT NULL AND discarded_at IS NULL
    ORDER BY workspace_id, first_guest_played_at, id
)
SELECT w.id AS workspace_id,
       playback.first_guest_played_at,
       min(follow_up.first_shared_at) AS next_recording_shared_within_7_days_at
FROM public.workspaces w
LEFT JOIN first_playback playback ON playback.workspace_id = w.id
LEFT JOIN public.recordings follow_up ON follow_up.workspace_id = w.id
    AND follow_up.id <> playback.id AND follow_up.discarded_at IS NULL
    AND follow_up.first_shared_at > playback.first_guest_played_at
    AND follow_up.first_shared_at <= playback.first_guest_played_at + interval '168 hours'
GROUP BY w.id, playback.first_guest_played_at
ORDER BY playback.first_guest_played_at DESC NULLS LAST, w.id;
