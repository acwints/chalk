import { createClient } from "@supabase/supabase-js";
import { corsHeaders } from "@supabase/supabase-js/cors";

const playbackWindowSeconds = 10 * 60;
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const recordingId = new RegExp(`^${uuid}$`);
const objectPath = new RegExp(`^${uuid}/${uuid}/video$`);
type LinkedRecording = {
  title: string;
  transcript: string | null;
  object_path: string;
};
const headers = {
  ...corsHeaders,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
const publishableKeys = JSON.parse(
  Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}",
);
const apiUrl = Deno.env.get("SUPABASE_URL") ?? "";
const publishableKey = publishableKeys.default ??
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY");
const supabase = createClient(
  apiUrl,
  secretKeys.default ?? Deno.env.get("SUPABASE_SECRET_KEY") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  { auth: { autoRefreshToken: false, persistSession: false } },
);

async function readTarget(
  request: Request,
): Promise<{ token: string } | { id: string } | null> {
  if (!request.body) return null;

  try {
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > 512) return null;
      body += decoder.decode(chunk, { stream: true });
    }
    const target = JSON.parse(body + decoder.decode());
    if (
      typeof target?.token === "string" &&
      /^[0-9a-f]{64}$/.test(target.token)
    ) return { token: target.token };
    if (
      typeof target?.recordingId === "string" &&
      recordingId.test(target.recordingId)
    ) return { id: target.recordingId };
    return null;
  } catch {
    return null;
  }
}

export async function viewRecording(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, {
      status: 405,
      headers: { ...headers, Allow: "POST, OPTIONS" },
    });
  }

  const unavailable = () =>
    Response.json({ error: "Recording unavailable" }, { status: 404, headers });
  const retry = () =>
    Response.json({ error: "Try again in a moment" }, { status: 503, headers });
  const target = await readTarget(request);
  if (!target) return unavailable();

  const authorization = request.headers.get("Authorization");
  const lookup = "token" in target
    ? supabase.rpc("resolve_recording_link", { p_token: target.token })
    : authorization?.startsWith("Bearer ")
    ? createClient(apiUrl, publishableKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    }).from("recordings").select("title, transcript, object_path")
      .eq("id", target.id).eq("status", "ready")
    : null;
  if (!lookup) return unavailable();
  const { data: recording, error } = await lookup.maybeSingle()
    .overrideTypes<LinkedRecording, { merge: false }>();
  if (error) {
    if (["42501", "PGRST301", "PGRST303"].includes(error.code)) {
      return unavailable();
    }
    console.error("Recording lookup failed");
    return retry();
  }
  if (!recording) return unavailable();
  if (!objectPath.test(recording.object_path)) return retry();

  const { data, error: storageError } = await supabase.storage.from(
    "recordings",
  )
    .createSignedUrl(recording.object_path, playbackWindowSeconds);
  if (storageError || !data) {
    console.error("Recording video signing failed");
    return retry();
  }

  // A worker can reach Storage through a private hostname. The browser uses the public gateway.
  const signed = new URL(data.signedUrl);
  return Response.json({
    title: recording.title,
    transcript: recording.transcript ?? "",
    videoUrl: signed.pathname + signed.search,
  }, { headers });
}
