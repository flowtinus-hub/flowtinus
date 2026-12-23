-- id: what the profile unlinks an identity by; the issuer and its subject are shown to nobody
ALTER TABLE external_identities ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE external_identities ADD CONSTRAINT external_identities_id UNIQUE (id);
