<script setup lang="ts">
import { computed, reactive, shallowRef } from "vue";
import { RotateCcw } from "@lucide/vue";
import DataTable from "../components/DataTable.vue";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { useMutation } from "../composables/useMutation";
import { canRetry, date, text } from "../utils/display";
import type { DataRow } from "../types";
const columns = [
  { key: "id", label: "投递 ID", minWidth: 190 },
  { key: "accountId", label: "用户账号", minWidth: 180 },
  { key: "occurrenceId", label: "提醒实例", minWidth: 180 },
  { key: "subscriptionId", label: "订阅", minWidth: 180 },
  { key: "deviceName", label: "目标设备", minWidth: 160 },
  { key: "remindAt", label: "提醒时间", minWidth: 165, kind: "date" as const },
  { key: "status", label: "状态", width: 120, kind: "status" as const },
  { key: "attempts", label: "尝试次数", width: 110, kind: "number" as const },
  { key: "reason", label: "失败原因", minWidth: 210 },
  { key: "receiptSummary", label: "处理回执", minWidth: 170 },
  {
    key: "nextAttemptAt",
    label: "下次尝试",
    minWidth: 160,
    kind: "date" as const,
  },
  {
    key: "createdAt",
    label: "创建时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
];
const mutation = useMutation();
const refreshKey = shallowRef(0);
const dialog = shallowRef(false);
const delivery = shallowRef<DataRow | null>(null);
const form = reactive({ accountId: "", reason: "" });
const eligible = computed(() =>
  delivery.value ? canRetry(delivery.value) : false,
);
const blockedReason = computed(() =>
  !delivery.value
    ? ""
    : delivery.value.deliveryUnknown === true ||
        delivery.value.status === "delivery_unknown"
      ? "发送结果未知时不会提供自动重试，以免造成重复提醒。请先通过接收端或审计信息核实。"
      : !eligible.value
        ? "该记录当前不可安全重试；只有确认失败且服务端允许重试时才开放此操作。"
        : "",
);
function openRetry(row: DataRow) {
  delivery.value = row;
  form.accountId = String(row.accountId || "");
  form.reason = "";
  dialog.value = true;
}
async function submitRetry() {
  if (
    !delivery.value ||
    !eligible.value ||
    !form.accountId.trim() ||
    !form.reason.trim()
  )
    return;
  const result = await mutation.mutate(
    `reminders/${encodeURIComponent(String(delivery.value.id))}/retry`,
    {
      method: "POST",
      body: { accountId: form.accountId.trim(), reason: form.reason.trim() },
    },
    "重试提醒投递",
  );
  if (result) {
    dialog.value = false;
    refreshKey.value++;
  }
}
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="提醒投递"
      eyebrow="REMINDER DELIVERIES"
      subtitle="追踪投递结果；只有明确失败且可重试的记录支持人工重试"
    /><el-alert
      title="送达状态未知时不会自动重发，避免用户收到重复提醒。以接收端回执和投递账本核验为准。"
      type="warning"
      show-icon
      :closable="false"
      class="page-alert"
    /><DataTable
      path="reminders"
      :columns="columns"
      :search="false"
      :refresh-key="refreshKey"
      action-width="100"
      ><template #cell-status="{ row }"
        ><StatusBadge :value="row.status" /></template
      ><template #actions="{ row }"
        ><el-tooltip
          :content="
            canRetry(row)
              ? '安全重试投递'
              : row.deliveryUnknown || row.status === 'delivery_unknown'
                ? '送达状态未知，不可重发'
                : '当前状态不支持重试'
          "
          ><button
            class="table-icon-link"
            :class="{ 'danger-link': canRetry(row) }"
            :disabled="!canRetry(row)"
            :aria-label="`重试提醒 ${text(row.id)}`"
            @click="openRetry(row)"
          >
            <RotateCcw :size="15" /></button></el-tooltip></template></DataTable
    ><el-dialog
      v-model="dialog"
      title="人工重试提醒"
      width="500px"
      :close-on-click-modal="false"
      ><p class="dialog-target">
        {{ text(delivery?.id) }} · {{ text(delivery?.userDisplayName) }}
      </p>
      <el-alert
        v-if="blockedReason"
        :title="blockedReason"
        type="warning"
        show-icon
        :closable="false"
      /><template v-else
        ><p class="dialog-description">
          此操作会尝试重新投递。请先核对用户账号与失败原因；服务端仍需校验投递状态并防止重复发送。
        </p>
        <el-form label-position="top"
          ><el-form-item label="用户账号 ID" required
            ><el-input
              v-model="form.accountId"
              autocomplete="off" readonly /></el-form-item
          ><el-form-item label="操作原因" required
            ><el-input
              v-model="form.reason"
              type="textarea"
              :rows="3"
              maxlength="500"
              show-word-limit /></el-form-item></el-form></template
      ><template #footer
        ><el-button @click="dialog = false">取消</el-button
        ><el-button
          v-if="!blockedReason"
          type="warning"
          :loading="mutation.pending.value"
          :disabled="!form.accountId.trim() || !form.reason.trim()"
          @click="submitRetry"
          >重试投递</el-button
        ></template
      ></el-dialog
    >
  </div>
</template>
