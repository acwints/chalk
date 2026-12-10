FROM denoland/deno:2.9.7

WORKDIR /app

COPY --chown=deno:deno supabase/functions/view-recording/ supabase/functions/view-recording/
COPY --chown=deno:deno supabase/functions/cleanup-recordings/ supabase/functions/cleanup-recordings/
COPY --chown=deno:deno supabase/templates/sign-in.html supabase/templates/sign-in.html
COPY --chown=deno:deno railway/server.ts railway/server.ts

USER deno
RUN deno cache --frozen --config=supabase/functions/view-recording/deno.json railway/server.ts

CMD ["run", "--no-prompt", "--cached-only", "--frozen", "--allow-net", "--allow-read=/app/supabase/templates/sign-in.html", "--allow-env=PORT,SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_PUBLISHABLE_KEY,SUPABASE_PUBLISHABLE_KEYS,SUPABASE_SERVICE_ROLE_KEY,SUPABASE_SECRET_KEY,SUPABASE_SECRET_KEYS,CHALK_CLEANUP_SECRET,CHALK_SERVICE_MODE", "--config=supabase/functions/view-recording/deno.json", "railway/server.ts"]
