-- Reports about packs. reporter_id becomes NULL when the reporter deletes their account.
CREATE TABLE reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id     uuid        NOT NULL REFERENCES packs (id) ON DELETE CASCADE,
  reporter_id text,
  reason      varchar(20) NOT NULL
    CHECK (reason IN ('inappropriate', 'spam', 'copyright', 'incorrect', 'other')),
  details     varchar(500) NOT NULL DEFAULT '',
  status      varchar(10) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

-- One open report per user and pack.
CREATE UNIQUE INDEX reports_one_open_per_user_idx
  ON reports (pack_id, reporter_id) WHERE status = 'open' AND reporter_id IS NOT NULL;
CREATE INDEX reports_status_idx ON reports (status, created_at);

-- Audit trail of moderator decisions. No foreign key on pack_id, so it survives pack deletion.
CREATE TABLE moderation_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id    uuid,
  pack_id      uuid        NOT NULL,
  moderator_id text,
  action       varchar(10) NOT NULL CHECK (action IN ('dismiss', 'hide', 'delete', 'unhide')),
  note         varchar(500) NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX moderation_log_pack_idx ON moderation_log (pack_id);
