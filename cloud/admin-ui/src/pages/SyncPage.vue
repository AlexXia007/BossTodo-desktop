<script setup lang="ts">
import { shallowRef } from "vue";
import { GitCompareArrows } from "@lucide/vue";
import { RouterLink } from "vue-router";
import DataTable from "../components/DataTable.vue";
import PageHeader from "../components/PageHeader.vue";
const tab = shallowRef("operations");
const conflictFilters = [
  { value: "unresolved", label: "待处理" },
  { value: "resolved", label: "已解决" },
];
const operations = [
  { key: "id", label: "操作 ID", minWidth: 190 },
  { key: "accountId", label: "用户账号", minWidth: 180 },
  { key: "deviceId", label: "设备", minWidth: 155 },
  { key: "spaceId", label: "空间", minWidth: 170 },
  { key: "revision", label: "修订号", width: 115, kind: "number" as const },
  { key: "entityCount", label: "记录数", width: 100, kind: "number" as const },
  {
    key: "createdAt",
    label: "开始时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
  {
    key: "payloadBytes",
    label: "数据字节数",
    minWidth: 165,
    kind: "number" as const,
  },
];
const conflicts = [
  { key: "id", label: "冲突 ID", minWidth: 190 },
  { key: "reason", label: "冲突原因", minWidth: 280 },
  { key: "accountId", label: "用户账号", minWidth: 180 },
  { key: "spaceId", label: "空间", minWidth: 160 },
  { key: "deviceId", label: "设备", minWidth: 190 },
  { key: "resolvedAt", label: "解决时间", minWidth: 170, kind: "date" as const },
  { key: "status", label: "状态", width: 115, kind: "status" as const },
  {
    key: "createdAt",
    label: "发现时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
];
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="同步运维"
      eyebrow="SYNC OPERATIONS"
      subtitle="同步流水、冲突与用户数据一致性"
      ><template #default
        ><span class="scope-note"
          ><GitCompareArrows :size="15" />只读排查</span
        ></template
      ></PageHeader
    >
    <div class="operations-tabs" role="tablist" aria-label="同步运维视图">
      <button
        role="tab"
        :aria-selected="tab === 'operations'"
        :class="{ selected: tab === 'operations' }"
        @click="tab = 'operations'"
      >
        同步流水</button
      ><button
        role="tab"
        :aria-selected="tab === 'conflicts'"
        :class="{ selected: tab === 'conflicts' }"
        @click="tab = 'conflicts'"
      >
        冲突记录
      </button>
    </div>
    <DataTable
      v-if="tab === 'operations'"
      path="sync/operations"
      :columns="operations"
      :search="false"
    /><DataTable
      v-else
      path="sync/conflicts"
      :columns="conflicts"
      :filters="conflictFilters"
      :search="false"
    >
      <template #cell-accountId="{ row }">
        <RouterLink :to="`/users/${encodeURIComponent(String(row.accountId))}`" title="查看用户与申请排障权限">{{ row.accountId }}</RouterLink>
      </template>
    </DataTable>
    <section v-if="tab === 'conflicts'" class="notice-line">
      <strong>内容读取需单独授权</strong
      ><span
        >请先在对应用户详情中填写原因并申请限时只读权限。冲突记录本身不开放内容读取或修改。</span
      >
    </section>
  </div>
</template>
