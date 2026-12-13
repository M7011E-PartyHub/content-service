# PartyHub — Content Service

Node.js + TypeScript microservice for user-created question packs and content moderation in **PartyHub**.

## Tech Stack

- **Runtime:** Node.js 22 + TypeScript
- **Database:** PostgreSQL (`contentdb`)
- **Messaging:** RabbitMQ via `@partyhub/events#v1.0.0` (`user.deleted` consumer)
- **Auth:** Keycloak JWKS JWT validation (RS256) with role-based access control (`player`, `moderator`, `admin`)
- **Gateway Route:** `/api/content` (via Traefik Ingress)

## Service Responsibilities

- Create, list, update, and serve custom question packs for `game-service` and `frontend`.
- Enforce moderator/admin RBAC for pack approval and moderation workflows.
- Consume `user.deleted` events from RabbitMQ to remove or anonymise user-authored content (GDPR).
- Expose `GET /health` for Kubernetes liveness and readiness probes, plus OpenAPI / Swagger documentation.

## Consumed Events

| Queue | Routing Key | Behavior |
| :--- | :--- | :--- |
| `content.user-deleted` | `user.deleted` | Deletes or anonymises question packs/metadata owned by the deleted `userId` (GDPR) |

## Environment Variables

| Variable | Description | Local Default |
| :--- | :--- | :--- |
| `PORT` | HTTP server port | `3004` |
| `DATABASE_URL` | PostgreSQL connection string (`contentdb`) | `postgres://partyhub:change-me-local@localhost:5432/contentdb` |
| `RABBITMQ_URL` | RabbitMQ AMQP URL (injected via K8s Secret in K3s) | `amqp://partyhub:password@localhost:5672` |
| `KEYCLOAK_ISSUER` | Keycloak realm issuer URL | `http://localhost:8080/realms/partyhub` |
| `KEYCLOAK_JWKS_URL` | Keycloak JWKS endpoint | `http://localhost:8080/realms/partyhub/protocol/openid-connect/certs` |

## Local Development

Requires local PostgreSQL (`contentdb`), RabbitMQ, and Keycloak running via [`Infrastructure/deploy/local`](https://github.com/M7011E-PartyHub/Infrastructure/tree/main/deploy/local) (`docker compose up -d`).

```bash
cp .env.example .env
npm ci
npm run dev
npm test
```

## CI/CD & Deployment

Merging to `main` triggers `.github/workflows/ci.yml`, which calls `M7011E-PartyHub/Infrastructure/.github/workflows/service-ci.yml@main`:
1. Runs `npm ci` and `npm test`.
2. Builds and pushes `ghcr.io/m7011e-partyhub/content-service:<sha>`.
3. Bumps `image.tag` in `Infrastructure/values/content-service.yaml`.
4. **Argo CD** automatically syncs the release to the `partyhub` namespace on K3s.
