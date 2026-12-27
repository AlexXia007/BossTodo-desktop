<script setup lang="ts">
import EntityPage from "./EntityPage.vue";
const config = {
  title: "Agent 授权",
  eyebrow: "AGENT AUTHORIZATIONS",
  subtitle: "查看授权来源、权限范围与最近使用情况。不展示令牌或密钥。",
  path: "agents",
  filters: [
    { value: "active", label: "正常" },
    { value: "revoked", label: "已撤销" },
  ],
  columns: [
    { key: "agentId", label: "授权 ID", minWidth: 180 },
    { key: "accountId", label: "用户账号", minWidth: 180 },
    { key: "clientId", label: "客户端", minWidth: 180 },
    { key: "scopes", label: "权限范围", minWidth: 230 },
    { key: "status", label: "状态", width: 115, kind: "status" as const },
    {
      key: "lastUsedAt",
      label: "最近使用",
      minWidth: 165,
      kind: "date" as const,
      sortable: true,
    },
    {
      key: "createdAt",
      label: "授权时间",
      minWidth: 165,
      kind: "date" as const,
      sortable: true,
    },
  ],
};
</script>
<template><EntityPage :config="config" /></template>
