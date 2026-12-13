-- Question packs. owner_id is the Keycloak "sub" (no foreign key: users live in another service).
CREATE TABLE packs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      text        NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 100),
  title         varchar(80) NOT NULL CHECK (char_length(btrim(title)) >= 3),
  description   varchar(500) NOT NULL DEFAULT '',
  language      varchar(5)  NOT NULL DEFAULT 'en',
  visibility    varchar(10) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  status        varchar(10) NOT NULL DEFAULT 'active'  CHECK (status IN ('active', 'hidden')),
  hidden_reason varchar(10) CHECK (hidden_reason IN ('auto', 'moderator')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT packs_hidden_reason_matches_status
    CHECK ((status = 'hidden') = (hidden_reason IS NOT NULL))
);

CREATE INDEX packs_owner_idx ON packs (owner_id);
CREATE INDEX packs_public_idx ON packs (created_at DESC)
  WHERE visibility = 'public' AND status = 'active';
