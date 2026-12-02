# JUANRAMUN III Timer

MUN conference timer with committee sessions, speech timers, delegations,
administrator tools, and synchronized Supabase-backed data.

## Run and validate

- `pnpm --filter @workspace/api-server dev` — local API on `API_PORT`
- `pnpm --filter @workspace/mun-timer-pro dev` — local Vite frontend
- `pnpm run typecheck` — typecheck workspace packages
- `pnpm run build` — typecheck and build workspace packages
- `pnpm --filter @workspace/api-server test` — API unit tests

## Stack

- pnpm workspaces, Node.js, TypeScript
- Frontend: React and Vite
- API: Express 5
- Data/auth: Supabase JavaScript client and Supabase Auth

## Data and deployment

- Apply `lib/db/supabase/migrations/0001_mun_timer_schema.sql` in the
  Supabase SQL Editor before starting the API.
- API secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY`, and `MUN_*` secrets.
- Keep the service-role key server-only; never expose it through `VITE_*`.
- Wasmer frontend and API are separate Node services. Both need the correct
  public origins (`VITE_API_BASE_URL`, `API_CORS_ORIGINS`).
- No direct `DATABASE_URL`/PostgreSQL connection or Drizzle ORM is used.

## Important behavior

- Committee access codes are unique, hashed for verification, encrypted for
  administrator reveal, and synchronized with Supabase Auth accounts.
- Committee sessions are exclusive until logout or administrator release.
- Timer state and speaking-history changes are performed through database RPCs
  to preserve atomic updates.
