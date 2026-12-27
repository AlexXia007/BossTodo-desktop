import type { Session } from "../types";
import { adminPath } from "../utils/paths";
import { adaptAdminData } from "./adapters";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

let csrfToken = "";
export function setCsrfToken(value: string) {
  csrfToken = value;
}
export function clearSession() {
  csrfToken = "";
  window.dispatchEvent(new Event("admin:session-expired"));
}

export function queryString(params: Record<string, unknown>) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "")
      query.set(key, String(value));
  });
  return query.toString();
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  raw?: boolean;
}

export async function api<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { body, raw, ...init } = options;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (method !== "GET" && method !== "HEAD") {
    if (!csrfToken)
      throw new ApiError(403, "MISSING_CSRF", "会话尚未就绪，请重新登录。");
    headers.set("x-admin-csrf", csrfToken);
    if (body !== undefined)
      headers.set(
        "Content-Type",
        raw ? "application/octet-stream" : "application/json",
      );
  }
  let response: Response;
  try {
    response = await fetch(adminPath(`api/v1/${path.replace(/^\/+/, "")}`), {
      ...init,
      method,
      headers,
      credentials: "same-origin",
      cache: "no-store",
      body:
        body === undefined
          ? undefined
          : raw
            ? (body as BodyInit)
            : JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "无法连接管理服务，请检查网络后重试。",
    );
  }
  if (response.status === 401) {
    clearSession();
    throw new ApiError(401, "UNAUTHORIZED", "登录已过期，请重新登录。");
  }
  if (response.status === 204 && response.ok) return undefined as T;
  const responseText = await response.text().catch(() => "");
  if (!response.ok) {
    const messages: Record<number, string> = {
      403: "没有操作权限或会话校验失败，请刷新登录。",
      404: "记录或接口不存在，请刷新列表。",
      409: "记录状态已变化，或该操作不满足执行条件，请刷新核对。",
      413: "文件超出服务端大小限制。",
      422: "提交内容不符合要求，请检查后重试。",
      429: "操作过于频繁，请稍后重试。",
    };
    throw new ApiError(
      response.status,
      "REQUEST_FAILED",
      messages[response.status] ||
        "操作未完成，请刷新核对状态后再决定是否重试。",
    );
  }
  if (!responseText.trim() && raw) return undefined as T;
  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch {
    throw new ApiError(
      response.status,
      "INVALID_RESPONSE",
      "服务返回格式异常，请稍后重试。",
    );
  }
  if (!payload || typeof payload !== "object")
    throw new ApiError(
      response.status,
      "INVALID_RESPONSE",
      "服务返回格式异常，请稍后重试。",
    );
  const envelope = payload as Record<string, unknown>;
  if (
    "code" in envelope &&
    envelope.code !== undefined &&
    ![0, "0", 200, "200", "OK", "ok", "SUCCESS", "success", null].includes(
      envelope.code as string | number | null,
    )
  ) {
    throw new ApiError(
      response.status,
      "APPLICATION_ERROR",
      "服务未接受该操作，请核对记录状态。",
    );
  }
  return adaptAdminData(
    path,
    "data" in envelope ? envelope.data : payload,
  ) as T;
}

export async function getSession(signal?: AbortSignal) {
  const session = await api<Session>("session", { signal });
  if (!session.admin?.id || !session.admin.username || !session.csrfToken)
    throw new ApiError(
      401,
      "INVALID_SESSION",
      "请通过统一身份登录管理控制台。",
    );
  setCsrfToken(session.csrfToken);
  return session;
}

export const entityPath = (kind: string, id: unknown) =>
  `${kind}/${encodeURIComponent(String(id))}`;
export function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "请求未完成，请稍后重试。";
}
