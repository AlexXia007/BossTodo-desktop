import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:5178";
const basePath = process.env.PUBLIC_BASE_PATH || "/bosstodo/admin/";
const baseSegments = basePath.split("/").filter(Boolean).join("/");
const normalizedBase = baseSegments ? `/${baseSegments}/` : "/";
const base = `${origin}${normalizedBase}`;
const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "127.0.0.1",
    "--port",
    "5178",
    "--strictPort",
  ],
  {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, PUBLIC_BASE_PATH: normalizedBase },
  },
);
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      ready = (await fetch(base)).ok;
      if (ready) break;
    } catch {}
    if (server.exitCode !== null)
      throw new Error(`Vite exited with ${server.exitCode}`);
    await delay(250);
  }
  if (!ready) throw new Error("Vite did not become ready");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  const mutations = [];
  const apiPrefix = `${normalizedBase}api/v1/`;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${origin}${apiPrefix}**`, async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const path =
      requestUrl.pathname.replace(apiPrefix, "") + requestUrl.search;
    const method = request.method();
    if (method !== "GET") {
      mutations.push({ path, csrf: request.headers()["x-admin-csrf"] });
      const data = path.endsWith("/access-grants")
        ? {
            id: "grant-1",
            expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          }
        : { id: "mock-result" };
      await route.fulfill({ json: { data, code: 0 } });
      return;
    }
    const data =
      path === "session"
        ? {
            admin: { id: "admin-1", username: "ops-admin" },
            csrfToken: "browser-test-csrf",
          }
        : path === "overview"
        ? {
            accounts: { total: 128, active: 120, disabled: 8 },
            activeDevices7d: 84,
            openConflicts: 2,
            syncOperations24h: 3,
            failedReminders: 1,
            services: { api: "healthy", database: "healthy" },
          }
          : path === "backups/capabilities"
            ? {
                executionEnabled: false,
                createEnabled: false,
                verifyEnabled: false,
                restoreTestEnabled: false,
                reason:
                  "当前备份合同尚未覆盖身份库与管理审计数据，因此完整系统备份操作暂未启用。",
              }
          : path.startsWith("reminders?")
            ? {
                items: [
                  {
                    account_id: "user-1",
                    delivery_id: "failed-delivery",
                    occurrence_id: "occurrence-1",
                    subscription_id: "subscription-1",
                    state: "scheduled",
                    attempts: 2,
                    next_attempt_at: "2026-11-09T10:00:00Z",
                    delivered_at: null,
                    last_error: "push unavailable",
                  },
                  {
                    account_id: "user-1",
                    delivery_id: "unknown-delivery",
                    occurrence_id: "occurrence-2",
                    subscription_id: "subscription-1",
                    state: "sending",
                    attempts: 1,
                    next_attempt_at: null,
                    delivered_at: null,
                    last_error: "",
                  },
                ],
                total: 2,
              }
            : path.startsWith("releases?")
              ? {
                    items: [
                    {
                      id: "release-1",
                      version: "2.1.0",
                      status: "draft",
                      notes: "Stability improvements",
                        files: [],
                    },
                  ],
                  total: 1,
                }
              : path === "users?"
                ? {
                    items: [
                      {
                        id: "user-1",
                        username: "ada",
                        status: "active",
                        profile: {
                          displayName: "Ada Chen",
                          email: "ada@example.test",
                          phone: "+1 555 0100",
                        },
                        stats: { lastSeenAt: "2026-11-09T10:00:00Z" },
                        createdAt: "2026-10-01T10:00:00Z",
                      },
                    ],
                    total: 1,
                  }
                : path === "users/user-1"
                  ? {
                      accountId: "user-1",
                      subject: "oidc-user-1",
                      onboarded: true,
                      status: "active",
                      createdAt: "2026-10-01T10:00:00Z",
                      profile: {
                        displayName: "Ada Chen",
                        phone: "+1 555 0100",
                        email: "ada@example.test",
                        timezone: "Asia/Shanghai",
                      },
                      deviceCount: 1,
                      agentCount: 1,
                      sessions: [{ id: "session-1", start: "2026-11-09T10:00:00Z", lastAccess: "2026-11-09T10:30:00Z", ipAddress: "192.0.2.3" }],
                      devices: [
                        {
                          deviceId: "device-1",
                          name: "Desktop",
                          status: "active",
                          lastSeenAt: "2026-11-09T10:00:00Z",
                        },
                      ],
                      agents: [
                        {
                          agentId: "agent-1",
                          displayName: "Codex",
                          clientId: "codex",
                          status: "active",
                          scopes: ["tasks:read"],
                        },
                      ],
                    }
                  : path.startsWith("users/user-1/content?")
                    ? {
                        items: [
                          {
                            id: "task-1",
                            title: "Quarterly review",
                            status: "active",
                          },
                        ],
                        total: 1,
                      }
                : path.startsWith("users/user-1/audit?")
                  ? { items: [], total: 0 }
                  : path.startsWith("audit?")
                    ? { items: [{ id: "audit-1", actor: "ops-admin", action: "retry_reminder", target: "user-1", outcome: "succeeded", details: { reason: "verified failure" }, created_at: "2026-11-09T10:00:00Z" }], total: 1 }
                    : path.startsWith("backups?")
                      ? { items: [{ id: "backup-1", operation_id: "operation-1", status: "verified", metadata: {}, created_at: "2026-11-09T10:00:00Z", verified_at: "2026-11-09T10:01:00Z" }], total: 1 }
                      : path.startsWith("users?")
                        ? {
                            items: [
                              {
                                id: "user-1",
                                username: "ada",
                                status: "active",
                                profile: {
                                  displayName: "Ada Chen",
                                  email: "ada@example.test",
                                  phone: "+1 555 0100",
                                },
                                stats: { lastSeenAt: "2026-11-09T10:00:00Z" },
                                createdAt: "2026-10-01T10:00:00Z",
                              },
                            ],
                            total: 1,
                          }
                        : { items: [], total: 0 };
    await route.fulfill({ json: { data, code: 0, message: "ok" } });
  });

  await page.goto(`${base}login`);
  await page.getByRole("button", { name: /使用统一身份登录/ }).click();
  await page.waitForURL(`${base}auth/login`);
  await page.goto(`${base}login`);
  await page.getByRole("button", { name: /使用统一身份登录/ }).click();
  await page.waitForURL(`${base}auth/login`);
  await page.goto(base);
  await page.getByRole("heading", { name: "运营总览" }).waitFor();
  await page.getByRole("link", { name: "用户", exact: true }).click();
  await page.getByText("Ada Chen").first().waitFor();
  await page.getByText("Ada Chen").first().click();
  await page.getByRole("heading", { name: "Ada Chen" }).waitFor();
  await page.getByRole("button", { name: /同步与内容/ }).click();
  await page.getByRole("button", { name: "申请 15 分钟只读权限" }).click();
  await page
    .getByLabel("操作原因")
    .fill("Investigate reported sync discrepancy");
  await page.getByRole("button", { name: "申请 15 分钟访问" }).click();
  await page.getByText("Quarterly review").waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  if (
    !mutations.some(
      (item) =>
        item.path.endsWith("/access-grants") &&
        item.csrf === "browser-test-csrf",
    )
  )
    throw new Error(
      "Grant mutation was not protected with the session CSRF token",
    );
  const desktopMetrics = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    body: document.body.innerText,
  }));
  if (desktopMetrics.width > desktopMetrics.client + 1)
    throw new Error(
      `Desktop horizontal overflow: ${desktopMetrics.width}/${desktopMetrics.client}`,
    );
  await page.screenshot({ path: "output/admin-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: "output/admin-mobile.png", fullPage: true });
  const mobileMetrics = await page.evaluate(() => {
    const sidebar = document.querySelector(".sidebar");
    const main = document.querySelector(".main-column");
    return {
      width: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      sidebar: sidebar
        ? {
            left: sidebar.getBoundingClientRect().left,
            width: getComputedStyle(sidebar).width,
            transform: getComputedStyle(sidebar).transform,
          }
        : null,
      mainMargin: main ? getComputedStyle(main).marginLeft : null,
      mobileMenu: getComputedStyle(document.querySelector(".mobile-menu"))
        .display,
    };
  });
  if (mobileMetrics.width > mobileMetrics.client + 1)
    throw new Error(
      `Mobile horizontal overflow: ${mobileMetrics.width}/${mobileMetrics.client}`,
    );
  if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(250);
  for (const [label, title] of [
    ["设备", "设备"],
    ["Agent 授权", "Agent 授权"],
    ["同步运维", "同步运维"],
    ["提醒投递", "提醒投递"],
    ["版本发布", "版本发布"],
    ["审计与备份", "审计与系统安全"],
  ]) {
    await page.getByRole("link", { name: label, exact: true }).click();
    await page.getByRole("heading", { name: title }).waitFor();
  }
  await page.getByRole("tab", { name: "备份作业" }).click();
  await page.getByText("backup-1").waitFor();
  await page
    .getByText("当前备份合同尚未覆盖身份库与管理审计数据")
    .waitFor();
  if (!(await page.getByRole("button", { name: "创建备份" }).isDisabled()))
    throw new Error(
      "Incomplete system backup must not be offered as executable",
    );
  await page.getByRole("link", { name: "版本发布", exact: true }).click();
  await page.getByRole("button", { name: "2.1.0", exact: true }).click();
  await page
    .getByRole("heading", { name: "Windows 安装包", exact: true })
    .waitFor();
  await page.getByRole("button", { name: /close/i }).last().click();
  await page.getByRole("link", { name: "提醒投递", exact: true }).click();
  await page
    .getByRole("button", { name: "重试提醒 failed-delivery" })
    .waitFor();
  if (
    await page
      .getByRole("button", { name: "重试提醒 failed-delivery" })
      .isDisabled()
  )
    throw new Error(
      "Explicitly failed, retryable delivery should allow manual retry",
    );
  if (
    !(await page
      .getByRole("button", { name: "重试提醒 unknown-delivery" })
      .isDisabled())
  )
    throw new Error("Delivery with unknown outcome must not allow a retry");
  await page.getByRole("link", { name: "审计与备份", exact: true }).click();
  await page.getByText("retry_reminder").waitFor();
  const logoutButton = page.getByRole("button", { name: "退出登录" });
  await logoutButton.click();
  await page.waitForURL(`${base}auth/login`);
  console.log(
    JSON.stringify(
      {
        result: "passed",
        desktop: { width: desktopMetrics.width, client: desktopMetrics.client },
        mobile: mobileMetrics,
        csrfProtectedWrites: mutations.length,
        pagesChecked: 8,
        reminderRetryGuards: "passed",
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  server.kill();
}
