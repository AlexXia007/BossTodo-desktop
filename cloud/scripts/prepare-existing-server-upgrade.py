"""Stage the current deployment format without changing credentials or identity."""
import argparse
import json
import os
from pathlib import Path
import shutil


def read_env(file):
    text = file.read_text(encoding="utf-8")
    result = {}
    for line in text.splitlines():
        if line.strip() and not line.lstrip().startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            result[key.strip()] = value.strip()
    return text, result


def prepare(previous, staged, runtime_image, identity_image):
    previous, staged = Path(previous).resolve(strict=True), Path(staged).resolve(strict=True)
    if previous == staged or previous in staged.parents or staged in previous.parents:
        raise ValueError("Existing and staged releases must be separate sibling directories")
    if (staged / ".env.server").exists() or (staged / ".upgrade-prepared.json").exists():
        raise ValueError("Staged release already contains deployment configuration")
    if not (staged / "docker-compose.server.yml").is_file():
        raise ValueError("Missing staged compose definition")
    _, values = read_env(previous / ".env.server")
    origin = values.get("PUBLIC_ORIGIN", "").rstrip("/")
    if not origin.startswith("https://"):
        raise ValueError("Existing production origin must use HTTPS")
    required = ["POSTGRES_ADMIN_PASSWORD", "BOSSTODO_APP_PASSWORD", "KEYCLOAK_DB_PASSWORD",
                "REMINDER_WORKER_PASSWORD", "BOSSTODO_AGENT_TOKEN_SECRET", "OBSERVABILITY_TOKEN",
                "PUSH_SINK_TOKEN", "PLATFORM_ADMIN_PASSWORD", "BACKUP_OPERATOR_PASSWORD",
                "ADMIN_IDENTITY_CLIENT_SECRET", "ADMIN_OIDC_CLIENT_SECRET", "ADMIN_BACKUP_SET_ID", "ADMIN_PORT"]
    if any(not values.get(key) for key in required):
        raise ValueError("Existing deployment is missing required preserved credentials")
    identity_dir = previous / "docker/server-keycloak"
    business_file = identity_dir / "bosstodo-realm.json"
    business = json.loads(business_file.read_text(encoding="utf-8"))
    manager = next((entry for entry in business.get("clients", [])
                    if entry.get("clientId") == "bosstodo-admin-service"), None)
    if business.get("realm") != "bosstodo" or not manager:
        raise ValueError("Missing current business realm or management client")
    if manager.get("secret") != values["ADMIN_IDENTITY_CLIENT_SECRET"]:
        raise ValueError("Existing management client secret differs; refusing credential rotation")
    old_admin_file = identity_dir / "bosstodo-admin-realm.json"
    admin = json.loads(old_admin_file.read_text(encoding="utf-8"))
    admin_client = next((entry for entry in admin.get("clients", [])
                         if entry.get("clientId") == "bosstodo-admin"), None)
    if admin.get("realm") != "bosstodo-admin" or not admin_client:
        raise ValueError("Missing current administrator realm or client")
    if admin_client.get("secret") != values["ADMIN_OIDC_CLIENT_SECRET"]:
        raise ValueError("Existing administrator client secret differs; refusing credential rotation")
    old_key = previous / "secrets/system-backup.key"
    if old_key.is_symlink() or not old_key.is_file() or not old_key.stat().st_size:
        raise ValueError("Existing backup key must be a nonempty regular file")
    target_identity = staged / "docker/server-keycloak"
    target_identity.mkdir(parents=True, exist_ok=True)
    for source in [business_file, old_admin_file]:
        target = target_identity / source.name
        shutil.copyfile(source, target)
        os.chmod(target, 0o600)
        # Keycloak runs as uid 1000 and must read the protected bind-mounted import.
        if os.name == "posix" and os.geteuid() == 0:
            os.chown(target, 1000, 0)
    env_file = staged / ".env.server"
    shutil.copyfile(previous / ".env.server", env_file)
    os.chmod(env_file, 0o600)
    target_key = staged / "secrets/system-backup.key"
    target_key.parent.mkdir(mode=0o700, exist_ok=True)
    shutil.copyfile(old_key, target_key)
    os.chmod(target_key, 0o600)
    images = {service: {"image": runtime_image} for service in ["cloud", "admin", "reminder-worker", "push-test-sink"]}
    images["keycloak"] = {"image": identity_image}
    # JSON is a YAML subset and avoids interpolating shell or secret values.
    (staged / "docker-compose.images.yml").write_text(json.dumps({"services": images}, indent=2) + "\n", encoding="utf-8")
    marker = {"previousRelease": str(previous), "stagedRelease": str(staged), "publicOrigin": origin,
              "preservedEnvKeys": sorted(values),
              "backupKeyPreserved": True, "administratorRealmPreserved": True,
              "images": {"runtime": runtime_image, "identity": identity_image},
              "composeRequiresRemoveOrphans": True,
              "mcpRunsInsideCloudService": True}
    (staged / ".upgrade-prepared.json").write_text(json.dumps(marker, indent=2) + "\n", encoding="utf-8")
    return marker


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("previous")
    parser.add_argument("staged")
    parser.add_argument("--runtime-image", required=True)
    parser.add_argument("--identity-image", required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(args.previous, args.staged, args.runtime_image, args.identity_image)))
