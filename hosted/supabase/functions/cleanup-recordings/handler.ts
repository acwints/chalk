import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const encoder = new TextEncoder();
const cleanupSecret = Deno.env.get("CHALK_CLEANUP_SECRET") ?? "";
const expected = encoder.encode(`Bearer ${cleanupSecret}`);
const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  secretKeys.default ?? Deno.env.get("SUPABASE_SECRET_KEY") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const headers = { "Cache-Control": "no-store" };

export async function cleanupRecordings(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, {
      status: 405,
      headers: { ...headers, Allow: "POST" },
    });
  }
  const supplied = encoder.encode(request.headers.get("Authorization") ?? "");
  if (
    cleanupSecret.length < 32 || supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  const { data, error: claimError } = await supabase.rpc(
    "claim_recording_cleanup",
  );
  const batch = data as { id: string; object_path: string }[] | null;
  if (claimError || !batch) {
    console.error("Could not claim recordings for cleanup");
    return Response.json({ error: "Cleanup unavailable" }, {
      status: 503,
      headers,
    });
  }
  if (batch.length === 0) return Response.json({ removed: 0 }, { headers });

  const { error: storageError } = await supabase.storage.from("recordings")
    .remove(batch.map((recording) => recording.object_path));
  if (storageError) {
    console.error("Could not remove expired recording assets");
    return Response.json({ error: "Cleanup incomplete" }, {
      status: 503,
      headers,
    });
  }

  const { data: removed, error: databaseError } = await supabase.rpc(
    "finish_recording_cleanup",
    { p_recording_ids: batch.map((recording) => recording.id) },
  );
  if (databaseError || removed !== batch.length) {
    console.error("Could not finish recording cleanup");
    return Response.json({ error: "Cleanup incomplete" }, {
      status: 503,
      headers,
    });
  }
  return Response.json({ removed }, { headers });
}
