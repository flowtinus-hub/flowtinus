-- target_id: of whatever target_type says; the names are read with the events, never copied here
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  category text NOT NULL,
  action text NOT NULL,
  result text NOT NULL CHECK (result IN ('success', 'failure')),
  actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'command', 'unknown')),
  actor_id uuid REFERENCES users,
  target_type text,
  target_id uuid,
  workspace_id uuid REFERENCES workspaces,
  details jsonb NOT NULL DEFAULT '{}',
  address text,
  browser text,
  CHECK ((actor_kind = 'user') = (actor_id IS NOT NULL)),
  CHECK ((target_type IS NULL) = (target_id IS NULL))
);
CREATE INDEX audit_events_at ON audit_events (at DESC, id DESC);

CREATE TABLE server_setup (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  code_hash text,
  code_expires_at timestamptz,
  done_at timestamptz
);
INSERT INTO server_setup (done_at) SELECT min(created_at) FROM users WHERE is_admin;

-- however a server admin comes to be: the setup, a seed, another server admin
CREATE FUNCTION server_setup_done() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE server_setup SET done_at = now(), code_hash = NULL, code_expires_at = NULL WHERE done_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER users_server_setup_done AFTER INSERT OR UPDATE OF is_admin ON users
  FOR EACH ROW WHEN (NEW.is_admin) EXECUTE FUNCTION server_setup_done();
