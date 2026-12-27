# 身份服务隔离联调

## 边界

- Keycloak 是独立身份服务，BossTodo 云服务只校验 OIDC 身份并管理事项空间。
- 不在桌面程序或本仓库重新实现密码存储、注册凭证或找回密码协议。
- 测试只启动回环地址服务，使用随机账号凭证和独立 PostgreSQL / SQLite，不上传生产资料。
- `.runtime/` 中的 Java、Keycloak、导入文件均为本机测试产物，不提交到仓库，不进入桌面包。

## 运行

在本私有仓库中执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-test-identity-runtime.ps1
npm run test:identity:electron
npm run test:identity:recovery
```

首次下载校验固定 SHA-256，使用便携 Java 25 和 Keycloak 26.7.4，不修改系统 Java 安装或 PATH。
桌面路径由 `BOSSTODO_DESKTOP_ROOT` 指定；默认是相邻的开发目录。
桌面渲染端需先运行 `npm run build:renderer`。

测试中的真实链路：

1. 独立 Keycloak 开启授权码和 PKCE S256；不开放密码直连登录。
2. 浏览器执行真实登录，回调本机动态端口，桌面交换授权码。
3. 云服务通过实际 JWKS 校验访问凭证，再返回个人空间。
4. 两个真实 Electron 客户端经过确认，使用独立 SQLite 同步到真实 PostgreSQL。
5. 凭证由实际 Electron safeStorage 加密，测试退出与离线资料保留。

为了不打开或污染用户浏览器，测试仅把系统浏览器的启动动作转接到隔离的 Playwright 浏览器。身份验证、授权码交换、数据库、主进程、IPC 和 UI 均为真实实现，不用假登录或假同步接口替代。

## 必须核对的身份配置

- `basic` 默认客户端作用域提供稳定的用户标识；不能因缺少 `sub` 而在云服务中放宽鉴权。
- 访问凭证包含云服务的 audience、`iss/sub/sid/exp/iat` 和已验证邮箱。
- 请求 `offline_access` 时，用户和客户端必须具有相应授权；不能把缺少刷新凭证当作登录成功。
- 开启刷新凭证轮换和旧凭证重用检查。
- 桌面客户端是 public client，不把 client secret 打包到桌面应用。
- 身份与业务接口的 HTTPS、发行者、地区及客户端标识必须一起配置。

## 不是生产部署模板

当前测试使用内存身份数据库、`start-dev`、测试邮箱和允许回环 HTTP。这些设置不得直接用于公网部署。两项测试读取同一个 `config/identity-realm.json`，回调已经收紧为固定 `/callback` 路径，不使用通配符。恢复测试把邮件链接有效期从生产策略的 15 分钟缩短为 30 秒，以便实际等待并测试过期；其余邮箱、密码和登录保护策略不放宽。

生产发布前仍需独立验收：

- 真实邮件通道的注册、验证邮箱、忘记密码和恢复流程。
- 管理员 MFA 和管理员恢复渠道。
- HTTPS、持久化身份库、备份恢复、密钥轮换、监控告警。
- 云端会话撤销与身份服务退出的联动；离线退出不能冒称已经撤销云端会话。

测试报告与截图位于桌面项目的 `output/playwright/cloud-account/`。以 `report.json` 的最终 `status` 为准；部分 PASS 输出不代表整条旅程通过。

注册与恢复报告位于 `output/playwright/cloud-identity-recovery/`，与预置账号双端同步测试分开。测试邮件动作链接只保留在内存，不写进报告或截图地址栏；失败报告屏蔽 URL。恢复测试不是公网 SMTP 投递率或生产身份库持久化验收。

## 测试进程清理

Windows 测试通过 `scripts/lib/stop-test-postgres.js` 对本次启动的隔离数据库执行 `pg_ctl stop -m fast -w`，等待数据库及输出管道关闭。不要使用按进程名批量结束 PostgreSQL 的做法，也不要删除临时目录来强制解锁。测试依赖原先的强制结束方式曾留下 I/O 子进程，导致业务断言通过后 Node 仍未退出。

最终通过报告在资源清理完成后才写入，包含 `cleanupCompleted: true`；退出清理失败不能算完整通过。身份联调即使一个资源清理失败，也会继续尝试关闭其余隔离资源。
