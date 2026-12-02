# MUN Timer API

The API uses the Supabase JavaScript client for server-side data access and
Supabase Auth for committee sign-in. It manages committee codes, exclusive
sessions, timers, delegations, notes, and speaking history.

## Supabase setup

Create a Supabase project and apply the SQL migrations in
`lib/db/supabase/migrations/` in numeric order before starting the API. Existing
projects that have applied `0001` through `0003` should apply migrations
`0004` through `0007`; projects already through `0004` should apply `0005`
through `0007`; projects through `0005` should apply `0006` and `0007`;
projects through `0006` need only `0007_reactivate_committee_delegation.sql`.
Migration `0006` clears the legacy auto-populated queue and makes chair-selected
queue updates atomic. Migration `0007` adds countries safely and reactivates
archived assignments without changing their historical records. At startup,
the API seeds the initial committees, timers, sessions, supplied country lists,
and conference days 1–3.

Committee chairs add countries to the speaking queue explicitly. Administrators
can add and archive country assignments without deleting saved attendance or
intervention history.

The API requires both the public anon key (for committee Auth) and a
server-only service-role key (for database access and Auth administration).
Never expose the service-role key to the browser or store it in a `VITE_*`
variable. No direct PostgreSQL connection string is used.

## Configuration

Set these as environment variables or deployment secrets. Do not commit real
credentials.

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL` | Project URL from Supabase |
| `SUPABASE_ANON_KEY` | Public anon key used for committee Auth sign-in |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret server-side key for database/Auth administration |
| `PORT` | Platform-provided API port |
| `API_PORT` | Optional local API port; takes precedence over `PORT` |
| `MUN_SESSION_SECRET` | Random secret of at least 32 bytes for signing sessions |
| `MUN_PASSWORD_ENCRYPTION_KEY` | Base64-encoded random 32-byte AES key for revealing committee codes |
| `MUN_ADMIN_BOOTSTRAP_PASSWORD` | Admin login password, at least 16 characters |
| `API_CORS_ORIGINS` | Comma-separated exact browser origins allowed to call the API |
| `TRUST_PROXY` | Set to `1` only behind one trusted reverse proxy |
| `VITE_API_BASE_URL` | Public API origin baked into the frontend build |

Keep the MUN session and encryption keys stable. Changing the session secret
invalidates tokens; losing or changing the encryption key prevents revealing
stored committee codes and changes the fingerprints used to enforce code
uniqueness. Committee codes are stored as salted scrypt hashes for verification
and AES-256-GCM ciphertext for admin reveal.

## Local development

Run the API and frontend in separate terminals:

```powershell
pnpm --filter @workspace/api-server dev
pnpm --filter @workspace/mun-timer-pro dev
```

The Vite development server proxies same-origin `/api/*` requests to
`http://127.0.0.1:3001`; API requests must not fall through to Vite's SPA
fallback. If using a non-default API port, set `API_PORT` in the shell for both
processes before starting them. The API `dev` script rebuilds its `dist` output
before launch; restart that process after adding or changing routes so it does
not continue serving a stale build. Vite uses port 5173. Set
`API_CORS_ORIGINS` to the exact frontend origin when calling the API directly.
If hosting the API separately, set `VITE_API_BASE_URL` before building the
frontend and allow the deployed frontend origin in `API_CORS_ORIGINS`.

## Production and Wasmer

Build the API with `pnpm --filter @workspace/api-server build`, then start it
with `pnpm --filter @workspace/api-server start`. The API binds to
`0.0.0.0` and uses the platform-provided `PORT`; do not set `API_PORT` on the
deployed service.

Deploy the Vite frontend as a separate service. A frontend-only static deploy
does not run this API; both services must be reachable for synchronized
committee sessions and timers.

## Committee codes and sessions

Open the frontend and select **Administrator**. Sign in with
`MUN_ADMIN_BOOTSTRAP_PASSWORD`, then set a distinct 8–128 character code for
each committee. Codes must be unique. The admin dashboard can reveal
configured codes, release a committee's active session, edit delegations and
notes, add or reactivate countries, and inspect paginated speaking history.

Committee session tokens are kept in that browser's local storage to survive
refreshes. Sign out when finished; closing the page or losing the network does
not release the session. An administrator can release it if the device is
unavailable. Access tokens expire after eight hours.

Timers and speaking history are stored in Supabase and polled by the active
committee screen. Starting a speech requires selecting its country. Each
intervention records the country, start/end timestamps, status, and accumulated
speaking duration, along with the explicitly selected conference day. The
committee screen requires selecting day 1, 2, or 3 before attendance can be
recorded or a new intervention can start. Attendance and speaking history are
available to the committee and administrator, scoped by conference day.
Committee login returns `409` with code `committee_session_occupied` when an
exclusive session already exists; an administrator must release it under
**Accesos y sesiones** before another chair can enter.
Login failures are temporarily throttled per client and
committee/admin route in each API process; keep platform-level rate limiting
enabled as well.

## API routes

- `POST /api/committees/:committeeId/login`
- `POST /api/committees/:committeeId/logout` (committee token)
- `POST /api/committees/:committeeId/heartbeat` (committee token)
- `GET /api/committees/:committeeId/delegations` (committee token)
- `GET /api/committees/:committeeId/days` (committee token)
- `GET /api/committees/:committeeId/attendance?dayId=...` (committee token)
- `PUT /api/committees/:committeeId/attendance` (committee token)
- `GET /api/committees/:committeeId/interventions?dayId=...` (committee token; paginated)
- `GET /api/committees/:committeeId/speaking-order` (committee token)
- `PUT /api/committees/:committeeId/speaking-order` (committee token)
- `GET /api/committees/:committeeId/alliances` (committee token)
- `POST /api/committees/:committeeId/alliances` (committee token)
- `PUT /api/committees/:committeeId/alliances/:allianceId` (committee token)
- `DELETE /api/committees/:committeeId/alliances/:allianceId` (committee token)
- `PUT /api/committees/:committeeId/delegations/:delegationId/note` (committee token)
- `GET /api/committees/:committeeId/timer` (committee token)
- `PUT /api/committees/:committeeId/timer` (committee token)
- `POST /api/admin/login`
- `GET /api/admin/dashboard` (admin token)
- `DELETE /api/admin/committees/:committeeId/session` (admin token)
- `GET /api/admin/committees/:committeeId/delegations` (admin token)
- `GET /api/admin/committees/:committeeId/archived-delegations` (admin token)
- `POST /api/admin/committees/:committeeId/delegations` (admin token; trims and validates the country name, rejects active duplicates, reactivates archived assignments)
- `DELETE /api/admin/committees/:committeeId/delegations/:delegationId` (admin token; archives the delegation without deleting its records)
- `PUT /api/admin/committees/:committeeId/delegations/:delegationId/note` (admin token)
- `GET /api/admin/committees/:committeeId/interventions` (admin token; optional `dayId`, `offset`, and `limit`)
- `GET /api/admin/days` and `POST /api/admin/days` (admin token; conference supports days 1–3)
- `GET /api/admin/attendance?dayId=...` and `PUT /api/admin/attendance` (admin token)
- `GET /api/admin/interventions?dayId=...` (admin token; conference-day history)
- `GET /api/admin/committees/:committeeId/password` (admin token)
- `PUT /api/admin/committees/:committeeId/password` (admin token)

The timer action body accepts `start` (with `delegationId` for a new speech),
`pause`, `reset`, or `set-duration` (with `durationSeconds`, from 0 to 359999).
