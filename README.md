# PartyHub Content service

Question packs for the party games, with sharing, reports and moderation.
Node.js 22 + TypeScript + Express 5, PostgreSQL (`contentdb`), Keycloak JWT, RabbitMQ.

| | |
|---|---|
| Port | `3002` |
| Swagger UI | `/api/content/docs` (JSON: `/api/content/openapi.json`) |
| Health | `/health` |
| Database | `contentdb`, migrations in `migrations/` (applied at start-up) |
| Consumes | `user.deleted` (queue `content.user-deleted`) |

## What it does

- **Packs**: create, edit, delete. A pack has 0 to 50 questions with 2 to 4 options, one correct answer and a time limit.
- **Visibility**: `private` (owner only, plus people it is shared with) or `public`.
- **Sharing**: the owner shares a private pack with specific users (Keycloak ids, e.g. friends).
- **Reports**: players report a pack. Three different open reports hide it automatically.
- **Moderation**: moderators and admins see the queue and dismiss, hide or delete. Every decision goes to an audit log.
- **Erasure**: when `user.deleted` arrives, the user's packs, shares and reports are removed (GDPR).

## API

All routes need `Authorization: Bearer <Keycloak access token>`. Errors look like `{ "error": { "code", "message", "details?" } }`.

| Method and path | Who | Notes |
|---|---|---|
| `GET /api/content/packs?scope=&q=&limit=&offset=` | any role | `scope`: `available` (default), `mine`, `public`, `shared` |
| `POST /api/content/packs` | player, host, moderator, admin | 201, max 50 packs per user, 30 creations per hour |
| `GET /api/content/packs/:id` | whoever can see it | 404 when it is private, hidden or missing |
| `PUT /api/content/packs/:id` | owner | `questions` replaces the whole list |
| `DELETE /api/content/packs/:id` | owner, admin | 204 |
| `GET/POST /api/content/packs/:id/shares`, `DELETE .../shares/:userId` | owner | |
| `POST /api/content/packs/:id/report` | any member except the owner | 409 when already reported, 10 per hour |
| `POST /api/content/packs/:id/unhide` | moderator, admin | |
| `GET /api/content/reports?status=` | moderator, admin | `open` (default), `resolved`, `dismissed` |
| `POST /api/content/reports/:id/resolve` | moderator, admin | `{ "action": "dismiss" \| "hide" \| "delete", "note" }` |

**Correct answers** (`correctIndex`) are returned only to the owner, to users with the `host` role (the game server starts a game with a host token) and to moderators. Other players receive the questions without them.

**Guests** (role `guest`) can read public packs but cannot create, share or report.

## Run it

```bash
npm ci
cp .env.example .env            # then edit the passwords
npm run dev                     # or: npm run build && npm start
```

In the local environment, the compose file `deploy/local/docker-compose.content-service.yml` (Infrastructure repo) starts the service next to Keycloak, Postgres and RabbitMQ.

## Tests

```bash
export TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:5432/contentdb_test   # created if missing
npm test                # 127 tests; database tests are skipped, with a warning, when Postgres is not reachable
npm run test:coverage   # statements 88 %, lines 91 % at the time of writing
```

The tests use a local RSA key instead of Keycloak. Authorization tests cover: no token, expired, wrong issuer, wrong key, `alg: none`, guest, player, host, moderator and admin.

## Configuration

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | required | |
| `PORT` | `3002` | |
| `KEYCLOAK_ISSUER` | `http://localhost:8080/realms/partyhub` | Must match the `iss` claim. In K3s: the public URL of the group's domain. |
| `KEYCLOAK_JWKS_URI` | `<issuer>/protocol/openid-connect/certs` | Set it to the internal URL when the issuer is not reachable from the pod. |
| `RABBITMQ_URL` | empty | Empty = no consumer (the service still runs). |
| `AUTO_HIDE_REPORTS` | `3` | Different users with an open report before a pack is hidden. |

## Design notes

- **No foreign key to users.** Users live in the User service. Packs store the Keycloak `sub` as `owner_id`; the service never calls the User service, so one can restart without the other.
- **Pack hidden vs. deleted.** Automatic hiding is reversible and needs no moderator to act first. A pack hidden by a moderator is not restored by dismissing a different report.
- **Audit log survives deletion.** `moderation_log` has no foreign key to `packs`, so the decision to delete stays on record. When a moderator deletes their account, their id becomes `NULL`.
- **Erasure is idempotent.** `processed_events` stores handled event ids; a redelivered message does nothing. A broken message goes to the dead-letter queue; a database error is retried.
- **Graceful shutdown.** On `SIGTERM` the service stops taking connections, finishes open requests and closes the pool, so rolling updates lose no requests.
- See `docs/database.md` (schema, REQ8–9) and `docs/security.md` (REQ21).
