-- method: the id of the provider it last came through; the identity itself is the issuer and its subject
CREATE TABLE external_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  method text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX external_identities_user ON external_identities (user_id);

-- null: the provider did not say when the person authenticated
ALTER TABLE sessions ALTER COLUMN authenticated_at DROP NOT NULL;

-- of an invitation: the email the person has at one provider, when it is not the user's
ALTER TABLE user_links
  ADD COLUMN provider_method text,
  ADD COLUMN provider_email text,
  ADD CONSTRAINT user_links_provider_check CHECK ((provider_method IS NULL) = (provider_email IS NULL));
