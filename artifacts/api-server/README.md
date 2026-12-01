# MUN API: synchronized committee sessions

The API and PostgreSQL are the source of truth for committee access, timers,
delegation notes, and speaking history. A committee can have one active session
at a time. It stays reserved until the committee signs out or an administrator
releases it; inactivity does not release the session.

## Required configuration

Configure these values as environment variables or deployment secrets. Never
commit real passwords, encryption keys, or database credentials.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `PORT` | Port for the API process |
| `MUN_SESSION_SECRET` | Random secret of at least 32 bytes for signing sessions |
| `MUN_PASSWORD_ENCRYPTION_KEY` | Base64-encoded random 32-byte AES key used to reveal committee codes |
| `MUN_ADMIN_BOOTSTRAP_PASSWORD` | Initial admin login password; at least 16 characters |
| `API_CORS_ORIGINS` | Comma-separated exact browser origins allowed to call the API |
| `TRUST_PROXY` | Set to `1` only behind one trusted reverse proxy |
| `VITE_API_BASE_URL` | API origin baked into the frontend build, e.g. `https://api.example.com` |
| `API_PORT` | Optional local API port; deployment uses the platform's `PORT` |

Keep the session and encryption keys stable. Changing the session secret
invalidates tokens; losing or changing the encryption key makes stored committee
codes impossible to reveal. Changing the bootstrap admin password immediately
invalidates existing admin tokens. Committee codes are stored as salted scrypt
hashes for login and encrypted with AES-256-GCM for administrator reveal.

## Database and deployment

Provision PostgreSQL, then apply the schema from the repository root:

```powershell
pnpm --filter @workspace/db push
```

For local development, copy `.env.local.example` to `.env.local` in the
repository root and fill in the values. The database script loads that file.
Use the PostgreSQL connection string from Supabase's **Connect** panel as
`DATABASE_URL`; this app does not need Supabase API keys in the frontend.
`API_PORT` runs the local API on port 3001 while `PORT` runs Vite on port 5173.
Start the API and frontend in separate terminals:

```powershell
pnpm --filter @workspace/api-server dev
pnpm --filter @workspace/mun-timer-pro dev
```

The API seeds the ten committees, initial timer/session rows, and the nine
country lists supplied so far when it starts. Seeding is idempotent and does
not overwrite existing rows. UNESCO has no assignments because its country
list was not supplied.

Build and run the API with the required environment variables set:

```powershell
pnpm --filter @workspace/api-server build
pnpm --filter @workspace/api-server start
```

For local development, set `API_CORS_ORIGINS` to the exact Vite origin, such as
`http://localhost:5173`. If the API is hosted separately, set
`VITE_API_BASE_URL` before building the frontend and allow the deployed
frontend's exact origin in `API_CORS_ORIGINS`.

A static Wasmer deployment alone cannot run this API or PostgreSQL. Host the
API on a Node-capable service and provision PostgreSQL separately; both services
must remain available during the conference for cross-device synchronization.

## Committee codes and sessions

Open the frontend and select **Administrator**. Sign in with
`MUN_ADMIN_BOOTSTRAP_PASSWORD`, then set a distinct 8–128 character code for
each committee. Codes must be unique. The admin dashboard can reveal configured
codes, release the active session for a committee, view its delegations and
notes, and inspect paginated speaking history.

Committee session tokens are kept in that browser's local storage to survive a
page refresh. Use **Sign out of committee** when finished; closing the page or
losing the network does not release the committee. An administrator can release
it if the device is unavailable. Access tokens expire after eight hours; if a
token expires while its lock is still active, the administrator must release
that session.

Timers are stored in PostgreSQL and polled by the active committee screen.
Starting a speech requires selecting its country. Each intervention records
the country, start/end timestamps, status, and accumulated speaking duration.
Notes are stored per delegation and can be edited in the admin dashboard.
Login failures are temporarily throttled per client and committee/admin route
in each API process; also keep platform-level rate limiting enabled.

## API routes

- `POST /api/committees/:committeeId/login`
- `POST /api/committees/:committeeId/logout` (committee token)
- `POST /api/committees/:committeeId/heartbeat` (committee token)
- `GET /api/committees/:committeeId/delegations` (committee token)
- `PUT /api/committees/:committeeId/delegations/:delegationId/note` (committee token)
- `GET /api/committees/:committeeId/timer` (committee token)
- `PUT /api/committees/:committeeId/timer` (committee token)
- `POST /api/admin/login`
- `GET /api/admin/dashboard` (admin token)
- `DELETE /api/admin/committees/:committeeId/session` (admin token)
- `GET /api/admin/committees/:committeeId/delegations` (admin token)
- `PUT /api/admin/committees/:committeeId/delegations/:delegationId/note` (admin token)
- `GET /api/admin/committees/:committeeId/interventions` (admin token; `offset`/`limit`)
- `GET /api/admin/committees/:committeeId/password` (admin token)
- `PUT /api/admin/committees/:committeeId/password` (admin token)

The timer action body accepts `start` (with `delegationId` for a new speech),
`pause`, `reset`, or `set-duration` (with `durationSeconds`, from 0 to 359999).
