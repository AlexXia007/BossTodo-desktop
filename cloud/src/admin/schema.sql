CREATE SCHEMA IF NOT EXISTS admin;
CREATE TABLE IF NOT EXISTS admin.admin_users (
 subject TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'active',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin.sessions (
 id TEXT PRIMARY KEY, subject TEXT NOT NULL, username TEXT NOT NULL, csrf TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS admin.login_attempts (
 id TEXT PRIMARY KEY, state TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin.audit (
 id UUID PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '',
 outcome TEXT NOT NULL, details JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_time ON admin.audit(created_at DESC);
CREATE TABLE IF NOT EXISTS admin.operations (
 id UUID PRIMARY KEY, actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
 input JSONB NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'running',
 result JSONB, error_code TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin.access_grants (
 id UUID PRIMARY KEY, actor TEXT NOT NULL, account_id TEXT NOT NULL, reason TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin.releases (
 id UUID PRIMARY KEY, version TEXT NOT NULL UNIQUE, notes TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','withdrawn')),
 platform TEXT NOT NULL DEFAULT 'windows-x64', created_by TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), published_at TIMESTAMPTZ, withdrawn_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS admin.release_files (
 release_id UUID NOT NULL REFERENCES admin.releases(id), name TEXT NOT NULL, storage_name TEXT NOT NULL,
 size BIGINT NOT NULL, sha512 TEXT NOT NULL, sha256 TEXT NOT NULL,
 kind TEXT NOT NULL CHECK (kind IN ('installer','blockmap')), PRIMARY KEY (release_id,name)
);
CREATE TABLE IF NOT EXISTS admin.release_channels (
 channel TEXT PRIMARY KEY, release_id UUID REFERENCES admin.releases(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin.backups (
 id UUID PRIMARY KEY, operation_id UUID, status TEXT NOT NULL, metadata JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), verified_at TIMESTAMPTZ
);
GRANT USAGE ON SCHEMA admin TO bosstodo_platform_admin;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA admin TO bosstodo_platform_admin;
REVOKE ALL ON SCHEMA admin FROM PUBLIC;
