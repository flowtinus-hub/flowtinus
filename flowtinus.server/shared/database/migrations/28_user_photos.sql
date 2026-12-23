CREATE TABLE user_photos (
  user_id uuid PRIMARY KEY REFERENCES users,
  version uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('png', 'jpeg', 'webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 204800)
);
