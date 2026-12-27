#!/usr/bin/env bash
set -euo pipefail

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=bosstodo_app_password="$BOSSTODO_APP_PASSWORD" \
  --set=keycloak_db_password="$KEYCLOAK_DB_PASSWORD" \
  --set=reminder_worker_password="$REMINDER_WORKER_PASSWORD" \
  --set=platform_admin_password="$PLATFORM_ADMIN_PASSWORD" <<'SQL'
CREATE DATABASE keycloak;

CREATE ROLE bosstodo_app LOGIN PASSWORD :'bosstodo_app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE keycloak LOGIN PASSWORD :'keycloak_db_password' NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE bosstodo_reminder_worker LOGIN PASSWORD :'reminder_worker_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE bosstodo_platform_admin LOGIN PASSWORD :'platform_admin_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;

ALTER DATABASE keycloak OWNER TO keycloak;

GRANT CONNECT ON DATABASE bosstodo TO bosstodo_app, bosstodo_reminder_worker, bosstodo_platform_admin;
GRANT CONNECT ON DATABASE keycloak TO keycloak;
SQL

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname keycloak \
  -c 'GRANT ALL ON SCHEMA public TO keycloak;'
