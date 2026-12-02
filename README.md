# JUANRAMUN III Timer

The MUN Timer frontend and API use Supabase for committee accounts, sessions,
delegations, timers, notes, and speaking history.

## Supabase setup

1. Create a Supabase project.
2. Open **SQL Editor** and run every migration in
   [`lib/db/supabase/migrations/`](lib/db/supabase/migrations/) in numeric order.
3. Configure the API with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
   `SUPABASE_SERVICE_ROLE_KEY`. Keep the service-role key server-side only;
   never add it to a `VITE_*` variable or the frontend.

The API uses the Supabase client, not a direct PostgreSQL connection. The
service-role key is required for server-side database operations; the anon key
is used for committee Supabase Auth sign-in.

## Local development

Copy `.env.local.example` to `.env.local` in the repository root and fill in
your own Supabase values and MUN secrets. Start the API and frontend in
separate terminals:

```powershell
pnpm --filter @workspace/api-server dev
pnpm --filter @workspace/mun-timer-pro dev
```

The API seeds the initial committees, timer/session rows, and supplied country
lists plus the three conference days when it starts. Committee chairs select
the current day before taking attendance or starting a speech; attendance and
speaking history are saved by committee and day. Migration
`0006_explicit_speaking_queue.sql` makes the chair's speaking queue start empty
and persists only countries explicitly added by the chair. Migration
`0007_reactivate_committee_delegation.sql` enables adding countries and restores
archived assignments without severing their historical records. Set
`VITE_API_BASE_URL` to the API origin before building the frontend if the API is
hosted separately.

## Wasmer deployment

Deploy the frontend and API as separate Node services. For the frontend, use
the repository root as the build context and:

```sh
pnpm install --frozen-lockfile
pnpm --filter @workspace/mun-timer-pro build
pnpm --filter @workspace/mun-timer-pro serve
```

Set `VITE_API_BASE_URL` to the public API origin at build time. The frontend
server listens on `0.0.0.0` and uses the platform-provided `PORT`.

For the API service, build with `pnpm --filter @workspace/api-server build` and
start with `pnpm --filter @workspace/api-server start`. Set the Supabase
variables, `MUN_SESSION_SECRET`, `MUN_PASSWORD_ENCRYPTION_KEY`,
`MUN_ADMIN_BOOTSTRAP_PASSWORD`, and `API_CORS_ORIGINS`. The API listens on
`0.0.0.0` and uses the platform-provided `PORT`.

See [`artifacts/api-server/README.md`](artifacts/api-server/README.md) for all
API settings and routes.
