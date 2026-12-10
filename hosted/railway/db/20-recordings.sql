CREATE TABLE public.recordings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    created_by text REFERENCES public."user"(id) ON DELETE SET NULL,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    transcript text CHECK (length(transcript) <= 200000),
    content_type text NOT NULL CHECK (content_type IN ('video/mp4', 'video/webm')),
    byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 262144000),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
    upload_id text,
    share_token_hash bytea UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    discarded_at timestamptz
);

CREATE INDEX recordings_workspace_created_idx ON public.recordings (workspace_id, created_at DESC);
CREATE INDEX recordings_cleanup_idx ON public.recordings (coalesce(discarded_at, created_at))
    WHERE discarded_at IS NOT NULL OR status = 'pending';
