-- Operators sign in to the Console through Better Auth. Its four
-- tables, generated with the Better Auth CLI (`auth generate`, 1.7.7) from
-- src/auth/operators/operator-auth-options.ts and renamed operator_*. Better
-- Auth never migrates at runtime: a change to those options needs a new
-- migration generated the same way. Ids are text UUIDs, written by Better Auth
-- and by Kithwire (bootstrap, invites).
CREATE TABLE operators (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  -- Better Auth stores and looks emails up lowercased.
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  email_verified BOOLEAN NOT NULL,
  image TEXT,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  -- Kithwire's own columns, which Better Auth neither reads nor writes. A
  -- Deployment owner holds manager and content_read on every Application
  -- plus the owner-only actions (src/auth/admin-access.ts). A disabled
  -- Operator has no Console session and is refused by the Admin API.
  is_owner BOOLEAN NOT NULL DEFAULT false,
  disabled_at TIMESTAMPTZ
);

CREATE TABLE operator_sessions (
  id TEXT NOT NULL PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  operator_id TEXT NOT NULL REFERENCES operators (id) ON DELETE CASCADE
);
CREATE INDEX operator_sessions_operator_id_idx ON operator_sessions (operator_id);

CREATE TABLE operator_accounts (
  id TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  operator_id TEXT NOT NULL REFERENCES operators (id) ON DELETE CASCADE,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at TIMESTAMPTZ,
  refresh_token_expires_at TIMESTAMPTZ,
  scope TEXT,
  -- The password hash of the credential account.
  password TEXT,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX operator_accounts_operator_id_idx ON operator_accounts (operator_id);

-- Set-password tokens: identifier is the SHA-256 of `reset-password:<token>`
-- (verification.storeIdentifier "hashed"), value the Operator's id.
CREATE TABLE operator_verifications (
  id TEXT NOT NULL PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX operator_verifications_identifier_idx ON operator_verifications (identifier);

-- An Operator's one role on an Application; content_read adds messages.read.
CREATE TABLE operator_roles (
  operator_id TEXT NOT NULL REFERENCES operators (id) ON DELETE CASCADE,
  application_id VARCHAR(64) NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'moderator', 'manager')),
  content_read BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (operator_id, application_id)
);
CREATE INDEX operator_roles_application ON operator_roles (application_id);
