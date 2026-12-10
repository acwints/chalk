import { cleanupRecordings } from "../supabase/functions/cleanup-recordings/handler.ts";
import { viewRecording } from "../supabase/functions/view-recording/handler.ts";

const noCache = { "Cache-Control": "no-store" };
const mode = Deno.env.get("CHALK_SERVICE_MODE") ?? "api";
if (mode !== "api" && mode !== "cleanup") {
  throw new Error("CHALK_SERVICE_MODE must be api or cleanup.");
}

if (mode === "cleanup") {
  const secret = Deno.env.get("CHALK_CLEANUP_SECRET") ?? "";
  const result = await cleanupRecordings(
    new Request("http://localhost/functions/v1/cleanup-recordings", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
    }),
  );
  if (!result.ok) {
    console.error(`Recording cleanup failed (HTTP ${result.status})`);
    Deno.exit(1);
  }
  const { removed } = await result.json();
  console.log(`Removed ${removed} abandoned recording(s)`);
} else {
  const port = Number(Deno.env.get("PORT") ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const signInTemplate = await Deno.readTextFile(
    new URL("../supabase/templates/sign-in.html", import.meta.url),
  );

  Deno.serve({ hostname: "0.0.0.0", port }, (request) => {
    switch (new URL(request.url).pathname) {
      case "/healthz":
        return request.method === "GET"
          ? Response.json({ status: "ok" }, { headers: noCache })
          : new Response(null, {
            status: 405,
            headers: { ...noCache, Allow: "GET" },
          });
      case "/auth/sign-in-template":
        return request.method === "GET"
          ? new Response(signInTemplate, {
            headers: { ...noCache, "Content-Type": "text/html; charset=utf-8" },
          })
          : new Response(null, {
            status: 405,
            headers: { ...noCache, Allow: "GET" },
          });
      case "/functions/v1/view-recording":
        return viewRecording(request);
      case "/functions/v1/cleanup-recordings":
        return cleanupRecordings(request);
      default:
        return new Response(null, { status: 404, headers: noCache });
    }
  });
}
