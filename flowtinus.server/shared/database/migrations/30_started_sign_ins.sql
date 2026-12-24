-- a sign-in on its way to a provider and back, for the browser that started it (browser_hash: of its cookie)
CREATE TABLE started_sign_ins (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  method text NOT NULL,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  purpose jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
