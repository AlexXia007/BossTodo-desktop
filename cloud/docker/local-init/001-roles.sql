-- Isolated development credentials, bound to loopback by Compose. Never deploy this file publicly.
CREATE ROLE bosstodo_app LOGIN PASSWORD 'local-test-app-only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE bosstodo_reminder_worker LOGIN PASSWORD 'local-test-worker-only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE bosstodo_platform_admin LOGIN PASSWORD 'local-test-platform-admin-password-2026-only' NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE keycloak_local LOGIN PASSWORD 'local-test-identity-only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE keycloak OWNER keycloak_local;
GRANT CONNECT ON DATABASE bosstodo TO bosstodo_app,bosstodo_reminder_worker,bosstodo_platform_admin;
