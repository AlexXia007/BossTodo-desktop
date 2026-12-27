import type { DataRow } from "../types";

function object(value: unknown): DataRow {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as DataRow)
    : {};
}

function identifier(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function rowView(value: unknown, kind: string): DataRow {
  const row = object(value);
  const common = {
    ...row,
    createdAt: row.createdAt ?? row.created_at,
    updatedAt: row.updatedAt ?? row.updated_at,
    accountId: row.accountId ?? row.account_id,
  };
  if (kind === "users")
    return { ...common, id: identifier(row.id ?? row.accountId ?? row.account_id) };
  if (kind === "audit")
    return {
      ...common,
      resource: row.resource ?? row.target,
      status: row.status ?? row.outcome,
      admin: row.admin ?? {
        username:
          typeof row.actor === "string"
            ? row.actor
            : object(row.actor).username,
      },
      reason: row.reason ?? object(row.details).reason,
    };
  if (kind === "backups")
    return {
      ...common,
      operationId: row.operationId ?? row.operation_id,
      verifiedAt: row.verifiedAt ?? row.verified_at,
      sizeBytes:
        row.sizeBytes ??
        object(row.metadata).sizeBytes ??
        object(row.metadata).size_bytes,
      checksum:
        row.checksum ??
        object(row.metadata).checksum ??
        object(row.metadata).sha256,
    };
  if (kind === "reminders")
    return {
      ...common,
      id: identifier(row.id ?? row.delivery_id),
      status:
        row.status ??
        (row.state === "scheduled" &&
        typeof row.last_error === "string" &&
        row.last_error.trim()
          ? "failed"
          : row.state),
      occurrenceId: row.occurrenceId ?? row.occurrence_id,
      subscriptionId: row.subscriptionId ?? row.subscription_id,
      nextAttemptAt: row.nextAttemptAt ?? row.next_attempt_at,
      deliveredAt: row.deliveredAt ?? row.delivered_at,
      remindAt: row.remindAt ?? row.remind_at,
      deviceName: row.deviceName ?? row.device_name ?? row.device_id,
      receiptSummary: Array.isArray(row.receipts) ? row.receipts.map(item => String(object(item).action || (object(item).kind === 'push' ? '投递回执' : '处理回执'))).join('、') : undefined,
      reason: row.reason ?? row.last_error,
    };
  if (kind === "devices" || kind === "agents")
    return {
      ...common,
      id: identifier(row.id ?? row.deviceId ?? row.agentId),
      name: row.name ?? row.displayName ?? row.deviceId ?? row.agentId,
      userDisplayName: row.userDisplayName ?? row.accountId ?? row.account_id,
      clientName: row.clientName ?? row.clientId,
      lastSeenAt: row.lastSeenAt ?? row.last_seen_at,
      lastUsedAt: row.lastUsedAt ?? row.last_used_at,
      createdAt: row.createdAt ?? row.created_at,
      revokedAt: row.revokedAt ?? row.revoked_at,
    };
  if (kind === "sync/operations" || kind === "sync/conflicts")
    return {
      ...common,
      id: identifier(row.id ?? row.operation_id),
      spaceId: row.spaceId ?? row.space_id,
      deviceId: row.deviceId ?? row.device_id,
      entityCount: row.entityCount ?? row.record_count,
      payloadBytes: row.payloadBytes ?? row.payload_bytes,
      resolvedAt: row.resolvedAt ?? row.resolved_at,
      status:
        row.status ??
        (kind === "sync/conflicts"
          ? row.resolved_at
            ? "resolved"
            : "unresolved"
          : undefined),
    };
  if (kind === "releases") {
    const uploaded = Array.isArray(row.files) ? row.files.map(object) : [];
    const installer = uploaded.find((file) => file.kind === "installer");
    const blockmap = uploaded.find((file) => file.kind === "blockmap");
    return {
      ...common,
      files: Array.isArray(row.files)
        ? { exe: installer, blockmap }
        : row.files,
      exeFileName: row.exeFileName ?? installer?.name,
      exeSize: row.exeSize ?? installer?.size,
      blockmapFileName: row.blockmapFileName ?? blockmap?.name,
    };
  }
  return common;
}

export function adaptAdminData(path: string, value: unknown): unknown {
  const endpoint = path.replace(/^\/+/, "").split("?")[0] || "";
  const data = object(value);
  if (Array.isArray(data.items)) {
    const kind = /^users\/[^/]+\/audit$/.test(endpoint) ? "audit" : endpoint;
    return { ...data, items: data.items.map((row) => rowView(row, kind)) };
  }
  if (/^users\/[^/]+$/.test(endpoint)) {
    const profile = object(data.profile);
    return {
      ...data,
      account: data.account ?? {
        id: data.accountId ?? data.id,
        username: data.username ?? profile.username,
        status: data.status,
        createdAt: data.createdAt,
        onboarded: data.onboarded,
      },
      sessions: Array.isArray(data.sessions) ? data.sessions : [],
      profile,
      identity: data.identity ?? {
        subject: data.subject,
        issuer: data.issuer,
        email: profile.email,
        emailVerified: Boolean(profile.emailVerifiedAt),
      },
      space: data.space ?? {},
      stats: data.stats ?? {
        deviceCount: data.deviceCount,
        agentCount: data.agentCount,
      },
      wechat: data.wechat ?? null,
      devices: Array.isArray(data.devices)
        ? data.devices.map((row) => rowView(row, "devices"))
        : [],
      agents: Array.isArray(data.agents)
        ? data.agents.map((row) => rowView(row, "agents"))
        : [],
    };
  }
  if (endpoint === "overview") {
    return {
      ...data,
      metrics: data.metrics ?? {
        ...data,
        totalUsers: object(data.accounts).total,
        activeDevices: data.activeDevices7d,
      },
      system: data.system ?? { status: object(data.services).api },
    };
  }
  return endpoint === "releases" ||
    /^releases\/[^/]+\/(publish|withdraw)$/.test(endpoint)
    ? rowView(value, "releases")
    : value;
}
