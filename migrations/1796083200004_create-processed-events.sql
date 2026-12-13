-- Event ids already handled, so a redelivered message is not processed twice.
CREATE TABLE processed_events (
  event_id     text PRIMARY KEY,
  event_type   text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
