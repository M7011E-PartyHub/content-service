-- A private pack can be shared with specific users (their Keycloak ids).
CREATE TABLE pack_shares (
  pack_id    uuid        NOT NULL REFERENCES packs (id) ON DELETE CASCADE,
  user_id    text        NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pack_id, user_id)
);

CREATE INDEX pack_shares_user_idx ON pack_shares (user_id);
