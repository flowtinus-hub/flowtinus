CREATE TABLE user_passwords (
  user_id uuid PRIMARY KEY REFERENCES users,
  hash text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- token_hash: of the cookie's value, which is kept nowhere
CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  token_hash text NOT NULL UNIQUE,
  method text NOT NULL,
  authenticated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- key: an email (its hash, whether a user has it or not) or a client's address
CREATE TABLE sign_in_attempts (
  key text PRIMARY KEY,
  attempts int NOT NULL,
  since timestamptz NOT NULL,
  blocked_until timestamptz
);
