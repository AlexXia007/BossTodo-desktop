# 同步历史校验能力：history-checkpoint-v1

本文件是公开数据合同的一部分，只描述客户端与服务端的交互，不包含私有服务实现。

当前开发基线使用同步协议 2。客户端与服务端均验证协议号及历史校验能力；旧协议请求在写入前被拒绝。

## 请求

以下账号/空间/设备鉴权接口都要求请求头 `X-BossTodo-History`：

- `GET /v1/spaces/:spaceId/sync/check`
- `GET /v1/spaces/:spaceId/sync/pull`
- `POST /v1/spaces/:spaceId/sync/push`
- `GET /v1/spaces/:spaceId/sync/conflicts/:operationId`
- `POST /v1/spaces/:spaceId/sync/resolve`

头部是 JSON：`{"revision":123,"hash":"64位小写十六进制摘要"}`，最长 200 字符。revision 是非负安全整数；从未同步的新资料库用 revision 0 和 64 个字符 0。它不是授权凭据，不能代替账号令牌或设备检查。

客户端使用自己实际确认/下载并持久化的证明，不从账号接口临时抓取最新版本冒充自己已看过。服务端在空间事务内检查此版本的历史身份，检查成功和业务操作之间不能留非事务竞态。

## 响应与持久化

- `sync/check` 成功返回 `{ "ok": true }`。只做当前分支核对，不替换本地证明。
- 上传和冲突提交的成功回执增加 `checkpoint: { revision, hash }`，版本与本次回执一致。幂等重试返回同一提交的证明。
- 下载响应增加同样的 `checkpoint`，其 revision 等于这一页的 `cursor`（不是尚未下载完的 targetRevision）。
- 客户端将回执证明和出队放在同一 SQLite 事务。分页证明与暂存同事务；完成整批下载才与业务图及游标一起提交。每次新请求也要携带已收到分页的最新证明，不能跨分叉继续拼接。
- hash 对客户端是透明的历史标识，由服务端产生，长度固定；不得包含账号资料、令牌或事项文本。

## 错误

- `HISTORY_PROOF_REQUIRED`：缺失/格式错误，或客户端已有旧同步数据但没有历史证明。不得自动将游标归零。
- `SYNC_HISTORY_CHANGED`：版本缺失、服务端回退、相同版本不同历史。停止传输并保留资料、队列、冲突选择和分页暂存，不能继续使用旧确认。

这两种状态都不等同于“退出登录”。本地编辑仍可用。恢复双方差异的预览、确认、原子重置、身份撤销记录和恢复世代是后续交付，不以本安全门槛代替。

## 恢复核对快照读取（recovery-snapshot-v1）

`POST /v1/spaces/:spaceId/recovery/snapshot` 是只读恢复通道，不提交业务操作。不要求客户端原同步历史与云端相同，否则分叉设备无法取得核对资料；仍必须验证登录会话、空间归属和设备授权。发现接口声明能力 `recovery-snapshot-v1`。

首次请求：

```json
{ "offset": 0 }
```

后续请求必须带第一页返回的 `checkpoint`，与 offset 一起发送。服务端持有空间锁，核对当前头部历史仍与该证明一致后读取当前页，事务结束释放锁。每页重新校验；期间云端提交或历史分叉返回 HTTP 409 / `RECOVERY_SNAPSHOT_CHANGED`，不能继续拼接原快照。

成功响应：

```json
{
  "protocolVersion": 2,
  "checkpoint": { "revision": 123, "hash": "64位小写十六进制摘要" },
  "offset": 0,
  "nextOffset": 100,
  "totalCount": 130,
  "hasMore": true,
  "records": []
}
```

上面的 records 数组仅省略展示；实际长度必须等于 nextOffset - offset。每条记录包含 table、key、value、version、fieldVersions，沿用公开数据合同；value 为 null 的删除记录也必须保留。按 table、key 的 UTF-8 字节序排列，与操作系统语言排序无关。

- 每页最多 100 条及 4 MiB 记录 JSON；响应封装另允许 64 KiB。客户端按字节限制读取响应，之后才解析 JSON。
- 当前快照最多 100000 条及约 64 MiB；服务端有容量预检，本机另按接收记录序列化大小限额。服务端预检使用 PostgreSQL JSON 大小，可能较本机保守，不承诺恰好支持边界值。
- 超限返回 `RECOVERY_SNAPSHOT_TOO_LARGE`；单条超过分页容量返回 `RECOVERY_RECORD_TOO_LARGE`。这些限制不是全量容量压测结论。
- 客户端先留存本机恢复证据，再开始读取。每页记录和偏移原子保存在独立 SQLite 暂存表；中断后可续读，异常整页回滚。完成时检查记录数量与完整任务图，通过后才标为 ready。
- **ready 仅代表核对资料读完，不是已恢复、已合并或已同步。** 不更新 sync_binding 的游标或历史证明，不清除原队列，不写任务表。
- 已完成快照重复读取不自动生成另一份；显式 restart 新建暂存，原份不删除。用户通过恢复核对界面确认后，进入私有云恢复提交和本机原子接入流程。
- 这是对当前云端固定版本的读取，不是长期保留的服务器物化快照；持续有更新时可能需要重新读取。恢复世代、最终提交时重新验证版本、用户选择、旧资料升级和身份恢复仍是必须完成的后续工作。
