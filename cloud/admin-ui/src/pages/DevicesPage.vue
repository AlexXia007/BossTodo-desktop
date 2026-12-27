<script setup lang="ts">
import EntityPage from "./EntityPage.vue";
const config = {
  title: "设备",
  eyebrow: "CONNECTED DEVICES",
  subtitle: "查看客户端、最近活动与连接状态",
  path: "devices",
  filters: [
    { value: "active", label: "正常" },
    { value: "revoked", label: "已撤销" },
  ],
  columns: [
    { key: "name", label: "设备", minWidth: 180 },
    { key: "accountId", label: "用户账号", minWidth: 180 },
    { key: "deviceId", label: "设备 ID", minWidth: 180 },
    { key: "status", label: "状态", width: 115, kind: "status" as const },
    { key: "platform", label: "系统", minWidth: 115 },
    { key: "architecture", label: "架构", minWidth: 100 },
    { key: "appVersion", label: "客户端版本", minWidth: 135 },
    { key: "syncStatus", label: "同步状态", minWidth: 125 },
    { key: "pendingChanges", label: "待上传", minWidth: 110, kind: "number" as const },
    {
      key: "lastSeenAt",
      label: "最近活动",
      minWidth: 165,
      kind: "date" as const,
      sortable: true,
    },
    {
      key: "createdAt",
      label: "登记时间",
      minWidth: 165,
      kind: "date" as const,
      sortable: true,
    },
  ],
};
</script>
<template><EntityPage :config="config" /></template>
