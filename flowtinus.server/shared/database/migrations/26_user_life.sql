-- activated_at: the first activation; null for someone who never signed in, whose handle may still be made again
ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN activated_at timestamptz DEFAULT now();
UPDATE users SET activated_at = created_at;
ALTER TABLE users
  ADD CONSTRAINT users_status_check CHECK (status IN ('invited', 'active', 'deactivated')),
  ADD CONSTRAINT users_activation_check CHECK (
    CASE status WHEN 'invited' THEN activated_at IS NULL WHEN 'active' THEN activated_at IS NOT NULL ELSE true END),
  ADD CONSTRAINT users_admin_active_check CHECK (status = 'active' OR NOT is_admin);

-- every email that is, or was, a user's: in one table, so that the current and the earlier ones are unique together
CREATE TABLE user_emails (
  user_id uuid NOT NULL REFERENCES users,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_emails_email ON user_emails (lower(email));
CREATE INDEX user_emails_user ON user_emails (user_id);
INSERT INTO user_emails (user_id, email, created_at) SELECT id, email, created_at FROM users;

CREATE FUNCTION users_email_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.activated_at IS NULL THEN
    DELETE FROM user_emails WHERE user_id = NEW.id;
  END IF;
  INSERT INTO user_emails AS kept (user_id, email) VALUES (NEW.id, NEW.email)
    ON CONFLICT (lower(email)) DO UPDATE SET email = EXCLUDED.email WHERE kept.user_id = EXCLUDED.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this email is, or was, of another user' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER users_email_kept AFTER INSERT OR UPDATE OF email ON users FOR EACH ROW EXECUTE FUNCTION users_email_kept();

-- set to null, the handle is made again from the email, but only before the first activation
CREATE OR REPLACE FUNCTION users_handle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  base text;
  n int := 1;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.handle IS NOT NULL AND (NEW.handle IS NOT NULL OR OLD.activated_at IS NOT NULL) THEN
    NEW.handle := OLD.handle;
    RETURN NEW;
  END IF;
  base := user_handle_base(NEW.email);
  NEW.handle := base;
  WHILE EXISTS (SELECT 1 FROM users WHERE handle = NEW.handle AND id <> NEW.id) LOOP
    n := n + 1;
    NEW.handle := base || n;
  END LOOP;
  RETURN NEW;
END
$$;

-- one of each kind per user: a new one takes the place of the one before
CREATE TABLE user_links (
  user_id uuid NOT NULL REFERENCES users,
  kind text NOT NULL CHECK (kind IN ('invitation', 'recovery')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, kind)
);
