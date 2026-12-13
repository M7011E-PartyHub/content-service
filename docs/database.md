# Content service: database design (REQ8–9)

Database `contentdb` in the shared PostgreSQL instance (one database per service). SQL migrations in `migrations/`
run in order at start-up under an advisory lock, so several replicas can start together.

## ER diagram

```mermaid
erDiagram
    PACKS ||--o{ QUESTIONS : contains
    PACKS ||--o{ PACK_SHARES : "shared with"
    PACKS ||--o{ REPORTS : "reported by"
    PACKS ||..o{ MODERATION_LOG : "decisions (no FK)"
    REPORTS ||..o{ MODERATION_LOG : "decided in (no FK)"

    PACKS {
        uuid id PK
        text owner_id "Keycloak sub, no FK"
        varchar title "3-80"
        varchar description "max 500"
        varchar language
        varchar visibility "private | public"
        varchar status "active | hidden"
        varchar hidden_reason "auto | moderator | null"
        timestamptz created_at
        timestamptz updated_at
    }
    QUESTIONS {
        uuid id PK
        uuid pack_id FK
        int position "unique per pack"
        varchar text "max 300"
        jsonb options "2-4 strings"
        smallint correct_index "0-3"
        smallint time_limit_seconds "5-120"
    }
    PACK_SHARES {
        uuid pack_id PK,FK
        text user_id PK "Keycloak sub"
        timestamptz created_at
    }
    REPORTS {
        uuid id PK
        uuid pack_id FK
        text reporter_id "null after account deletion"
        varchar reason
        varchar details
        varchar status "open | resolved | dismissed"
        timestamptz created_at
        timestamptz resolved_at
    }
    MODERATION_LOG {
        uuid id PK
        uuid report_id
        uuid pack_id
        text moderator_id "null for automatic hiding or after deletion"
        varchar action "dismiss | hide | delete | unhide"
        varchar note
        timestamptz created_at
    }
    PROCESSED_EVENTS {
        text event_id PK
        text event_type
        timestamptz processed_at
    }
```

## Why this design

| Decision | Reason |
|---|---|
| PostgreSQL | Packs, questions, shares and reports are related data with rules between them (a question belongs to one pack, one open report per user). Constraints and transactions enforce them in the database. A document store would move those rules into code. |
| `owner_id` / `user_id` are plain text, no foreign key | The users table belongs to the User service. A cross-database foreign key is impossible, and calling the User service on every request would couple the two services. Deleted users are cleaned up through the `user.deleted` event. |
| Questions in their own table, `options` as `jsonb` | Questions are edited and ordered (`position`, unique per pack). Options are always read and written together with the question and never queried alone, so a JSON array with a check constraint (2 to 4 items) is simpler than a fourth table. |
| `ON DELETE CASCADE` from packs | Deleting a pack removes its questions, shares and reports in one statement, with no orphans. |
| CHECK constraints | Lengths, visibility, status, option count, answer index and time limit are checked again by the database, so a bug in the service cannot store invalid data. `packs_hidden_reason_matches_status` guarantees that a pack has a hidden reason if and only if it is hidden. |
| Partial unique index on open reports | One open report per user and pack, enforced under concurrency. After a report is closed the user may report again. |
| Partial index for public packs | The browse page only reads active public packs, ordered by date. |
| `moderation_log` without foreign keys | Evidence of a moderator's decision must outlive the pack that was deleted. |
| `processed_events` | A redelivered `user.deleted` is recognised and skipped (idempotent consumer). |
| `reports.reporter_id` becomes NULL on erasure | The report is still useful for moderation, but no longer identifies a person. |

## Data that identifies a person

Only Keycloak ids: `packs.owner_id`, `pack_shares.user_id`, `reports.reporter_id`, `moderation_log.moderator_id`.
No names, emails or nicknames are stored in this service (data minimisation, REQ24–25).
