-- one row: a new link takes the place of the one before, and of the session that one opened
CREATE TABLE emergency_recovery (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  user_id uuid NOT NULL REFERENCES users,
  link_hash text,
  session_id uuid,
  session_hash text,
  expires_at timestamptz NOT NULL,
  CHECK ((session_id IS NULL) = (session_hash IS NULL)),
  CHECK ((link_hash IS NULL) <> (session_hash IS NULL))
);
