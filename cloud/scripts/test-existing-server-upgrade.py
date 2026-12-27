import importlib.util
import json
import os
from pathlib import Path
import shutil
import tempfile

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("prepare_upgrade", root / "scripts/prepare-existing-server-upgrade.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

with tempfile.TemporaryDirectory(prefix="bosstodo-stage-") as temporary:
    base = Path(temporary)
    current = base / "current"
    identity = current / "docker/server-keycloak"
    identity.mkdir(parents=True)
    keys = ["POSTGRES_ADMIN_PASSWORD", "BOSSTODO_APP_PASSWORD", "KEYCLOAK_DB_PASSWORD",
            "REMINDER_WORKER_PASSWORD", "BOSSTODO_AGENT_TOKEN_SECRET", "OBSERVABILITY_TOKEN",
            "PUSH_SINK_TOKEN", "PLATFORM_ADMIN_PASSWORD", "BACKUP_OPERATOR_PASSWORD",
            "ADMIN_IDENTITY_CLIENT_SECRET", "ADMIN_OIDC_CLIENT_SECRET", "ADMIN_BACKUP_SET_ID", "ADMIN_PORT"]
    values = {"PUBLIC_ORIGIN": "https://example.test/bosstodo", **{key: "test-" + key for key in keys}}
    original = ("# Current configuration\r\n" + "".join(key + "=" + value + "\r\n" for key, value in values.items())).encode()
    (current / ".env.server").write_bytes(original)
    for filename, realm, client, secret in [
        ("bosstodo-realm.json", "bosstodo", "bosstodo-admin-service", values["ADMIN_IDENTITY_CLIENT_SECRET"]),
        ("bosstodo-admin-realm.json", "bosstodo-admin", "bosstodo-admin", values["ADMIN_OIDC_CLIENT_SECRET"]),
    ]:
        (identity / filename).write_text(json.dumps({"realm": realm, "clients": [{"clientId": client, "secret": secret}],
            "users": [{"id": "retained-owner", "requiredActions": [], "credentials": [{"credentialData": "test-hash"}]}]}),
            encoding="utf-8")
    (current / "secrets").mkdir()
    key_file = current / "secrets/system-backup.key"
    key_file.write_bytes(b"current-test-backup-key\n")

    def stage(name):
        target = base / name
        target.mkdir()
        shutil.copyfile(root / "docker-compose.server.yml", target / "docker-compose.server.yml")
        return target

    fresh = stage("fresh")
    result = module.prepare(current, fresh, "bosstodo-runtime:test", "bosstodo-identity:test")
    assert result["backupKeyPreserved"] and result["administratorRealmPreserved"]
    assert result["composeRequiresRemoveOrphans"] and result["mcpRunsInsideCloudService"]
    assert "mcp" not in json.loads((fresh / "docker-compose.images.yml").read_text(encoding="utf-8"))["services"]
    for relative in [".env.server", "secrets/system-backup.key",
                     "docker/server-keycloak/bosstodo-realm.json", "docker/server-keycloak/bosstodo-admin-realm.json"]:
        assert (current / relative).read_bytes() == (fresh / relative).read_bytes()
        if os.name == "posix":
            assert (fresh / relative).stat().st_mode & 0o777 == 0o600
    assert (current / ".env.server").read_bytes() == original
    try:
        module.prepare(current, fresh, "ignored", "ignored")
        raise AssertionError("Existing stage overwritten")
    except ValueError:
        pass
    for name, missing in [("missing-key", key_file), ("missing-realm", identity / "bosstodo-admin-realm.json")]:
        saved = missing.read_bytes()
        missing.unlink()
        target = stage(name)
        try:
            module.prepare(current, target, "ignored", "ignored")
            raise AssertionError("Missing current configuration accepted")
        except (ValueError, FileNotFoundError):
            assert sorted(item.name for item in target.iterdir()) == ["docker-compose.server.yml"]
        finally:
            missing.write_bytes(saved)
    incomplete = stage("missing-env")
    (current / ".env.server").write_text("PUBLIC_ORIGIN=https://example.test/bosstodo\n", encoding="utf-8")
    try:
        module.prepare(current, incomplete, "ignored", "ignored")
        raise AssertionError("Missing environment accepted")
    except ValueError:
        assert sorted(item.name for item in incomplete.iterdir()) == ["docker-compose.server.yml"]
print("PASS current release staging: exact configuration bytes, protected file permissions, repeat and incomplete input rejection")
