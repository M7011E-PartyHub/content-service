-- Questions belong to exactly one pack and are deleted with it.
CREATE TABLE questions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id            uuid        NOT NULL REFERENCES packs (id) ON DELETE CASCADE,
  position           integer     NOT NULL CHECK (position >= 0),
  text               varchar(300) NOT NULL CHECK (char_length(btrim(text)) >= 1),
  options            jsonb       NOT NULL
    CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 4),
  correct_index      smallint    NOT NULL CHECK (correct_index BETWEEN 0 AND 3),
  time_limit_seconds smallint    NOT NULL DEFAULT 20 CHECK (time_limit_seconds BETWEEN 5 AND 120),
  CONSTRAINT questions_pack_position_unique UNIQUE (pack_id, position)
);
