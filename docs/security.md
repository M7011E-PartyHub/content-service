# Content service: SQL injection and XSS protection (REQ21)

## SQL injection

1. **Every value goes through a bind parameter** (`$1`, `$2`, ...) in `pg`. No query is built by joining user input into the SQL text.
2. The few places where SQL text is assembled (list scopes, the optional search, the `UPDATE` column list) join **fixed fragments written in the code**. Only the number of `$n` placeholders changes. The search uses `strpos(lower(title), lower($2)) > 0`, so `%` and `_` from the user are ordinary characters and need no escaping.
3. **Ids in paths are validated as UUIDs** before they reach the database (`400 invalid_id`).
4. **Request bodies are validated with strict schemas** (unknown fields are rejected, so a client cannot set `ownerId`, `status` and so on). Query values such as `scope` are enums.
5. The database account of the service only needs access to `contentdb`.

Tests: `test/security.test.ts` sends six injection payloads (`'; DROP TABLE packs; --`, `' OR '1'='1`, `UNION SELECT ...`, ...) through the search, the path ids and every text field, and checks that the data is intact and stored as plain text.

## Cross-site scripting (XSS)

1. **Output is escaped by the frontend.** React renders all pack text as text nodes. The frontend never uses `dangerouslySetInnerHTML`.
2. **Input is sanitised as a second layer** (`src/sanitize.ts`), for titles, descriptions, questions, options and report details:
   - Unicode NFKC normalisation (so full-width `＜script＞` is caught).
   - `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>` blocks are removed with their content; comments and every other tag are removed; this runs twice so nested tricks like `<scr<script></script>ipt>` do not survive.
   - Control characters, zero-width characters and bidirectional overrides are removed.
   - Whitespace is normalised. A value that is empty after sanitising is rejected.
   - A lone `<` or `>` in maths such as `3 < 5` is kept, because it is harmless once output is escaped.
3. **Response headers**: `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, no `X-Powered-By`. Every response is JSON.
4. **Size limits**: 200 kB per request body, lengths per field, 50 questions per pack, 50 packs per user, 30 pack creations and 10 reports per user and hour.

## Authentication and authorization

- Every `/api/content` route validates the Keycloak access token: RS256 signature (JWKS), issuer and expiry. Tokens with `alg: none`, another issuer, another key or an expiry in the past are rejected (`test/auth.test.ts`).
- Roles come from `realm_access.roles`: `guest` (read only), `player`, `host` (sees correct answers to start a game), `moderator` and `admin` (report queue).
- Ownership is checked per request. A private pack that the caller cannot see answers `404`, never `403`, so its existence is not revealed.
