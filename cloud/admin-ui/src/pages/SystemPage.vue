<script setup lang="ts">
import { computed, onMounted, reactive, shallowRef, watch } from "vue";
import {
  KeyRound,
  ShieldCheck,
  ShieldEllipsis,
  DatabaseBackup,
  ScanSearch,
} from "@lucide/vue";
import DataTable from "../components/DataTable.vue";
import PageHeader from "../components/PageHeader.vue";
import ReasonDialog from "../components/ReasonDialog.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { api } from "../api/client";
import { useMutation } from "../composables/useMutation";
import { jobRevision } from "../composables/useJobs";
import { text } from "../utils/display";
import type { DataRow } from "../types";
const tab = shallowRef("audit");
const mutation = useMutation();
const refreshKey = shallowRef(0);
watch(jobRevision, () => refreshKey.value++);
const selected = shallowRef<DataRow | null>(null);
const backupCapabilities = shallowRef<DataRow | null>(null);
const backupCapabilityError = shallowRef("");
const restoreDialog = shallowRef(false);
const passwordOpen = shallowRef(false);
const password = reactive({
  currentPassword: "",
  newPassword: "",
  confirmation: "",
});
const passwordError = shallowRef("");
const passwordRules = computed(() => password.newPassword.length >= 8);
const passwordsMatch = computed(
  () => password.newPassword === password.confirmation,
);
const backupLabel = computed(() =>
  selected.value
    ? `${text(selected.value.id)} · ${text(selected.value.status)}`
    : "",
);
const backupUnavailableReason = computed(
  () =>
    text(backupCapabilities.value?.reason) ||
    backupCapabilityError.value ||
    "正在读取服务器备份能力。",
);
const auditColumns = [
  { key: "action", label: "管理操作", minWidth: 190 },
  { key: "admin.username", label: "管理员", minWidth: 145 },
  { key: "resource", label: "操作目标", minWidth: 180 },
  { key: "reason", label: "操作原因", minWidth: 220 },
  { key: "status", label: "结果", width: 110, kind: "status" as const },
  {
    key: "createdAt",
    label: "发生时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
];
const backupColumns = [
  { key: "id", label: "备份 ID", minWidth: 190 },
  { key: "status", label: "状态", width: 120, kind: "status" as const },
  {
    key: "createdAt",
    label: "创建时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
  {
    key: "verifiedAt",
    label: "最近校验",
    minWidth: 165,
    kind: "date" as const,
  },
  { key: "operationId", label: "关联作业", minWidth: 190 },
];
async function runBackup(action: "create" | "verify" | "restore-test") {
  const capability =
    action === "create"
      ? "createEnabled"
      : action === "verify"
        ? "verifyEnabled"
        : "restoreTestEnabled";
  if (!backupCapabilities.value?.[capability]) return;
  const body: DataRow = { action };
  if (action !== "create" && selected.value?.id)
    body.backupId = String(selected.value.id);
  if (action === "restore-test") body.confirmation = body.backupId;
  const result = await mutation.mutate<DataRow>(
    "backups",
    { method: "POST", body },
    action === "create"
      ? "创建系统备份"
      : action === "verify"
        ? "校验系统备份"
        : "执行备份恢复测试",
  );
  if (result) {
    restoreDialog.value = false;
    refreshKey.value++;
  }
}
onMounted(async () => {
  try {
    backupCapabilities.value = await api<DataRow>("backups/capabilities");
  } catch {
    backupCapabilityError.value =
      "无法确认服务器备份能力，备份操作已保持关闭。";
  }
});
async function changePassword() {
  passwordError.value = "";
  if (
    !password.currentPassword ||
    !passwordRules.value ||
    !passwordsMatch.value
  ) {
    passwordError.value = "请检查当前密码、新密码强度与两次输入是否一致。";
    return;
  }
  const result = await mutation.mutate(
    "password",
    { method: "POST", body: { ...password } },
    "修改管理员密码",
  );
  if (result) {
    passwordOpen.value = false;
    password.currentPassword = "";
    password.newPassword = "";
    password.confirmation = "";
    passwordError.value = "";
  } else passwordError.value = mutation.error.value;
}
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="审计与系统安全"
      eyebrow="SECURITY & OPERATIONS"
      subtitle="管理员操作留痕、系统备份与凭据管理"
      ><template #default
        ><span class="scope-note"
          ><ShieldCheck :size="15" />管理员私有区</span
        ></template
      ></PageHeader
    >
    <div class="operations-tabs" role="tablist" aria-label="系统安全视图">
      <button
        role="tab"
        :aria-selected="tab === 'audit'"
        :class="{ selected: tab === 'audit' }"
        @click="tab = 'audit'"
      >
        <ScanSearch :size="15" />操作审计</button
      ><button
        role="tab"
        :aria-selected="tab === 'backups'"
        :class="{ selected: tab === 'backups' }"
        @click="tab = 'backups'"
      >
        <DatabaseBackup :size="15" />备份作业</button
      ><button
        role="tab"
        :aria-selected="tab === 'security'"
        :class="{ selected: tab === 'security' }"
        @click="tab = 'security'"
      >
        <ShieldEllipsis :size="15" />管理员凭据
      </button>
    </div>
    <template v-if="tab === 'audit'"
      ><el-alert
        title="审计记录只读显示。敏感字段不会在界面中展开。"
        type="info"
        show-icon
        :closable="false"
        class="page-alert" /><DataTable
        path="audit"
        :columns="auditColumns"
        :search="false" /></template
    ><template v-else-if="tab === 'backups'"
      ><div class="backup-actions">
        <div>
          <h2>备份与恢复测试</h2>
          <p>创建备份、验证完整性，并运行隔离恢复测试。</p>
        </div>
        <el-button
          type="primary"
          :icon="DatabaseBackup"
          :loading="mutation.pending.value"
          :disabled="!backupCapabilities?.createEnabled"
          @click="runBackup('create')"
          >创建备份</el-button
        >
      </div>
      <el-alert
        v-if="!backupCapabilities?.executionEnabled"
        :title="backupUnavailableReason"
        type="warning"
        show-icon
        :closable="false"
        class="page-alert"
      />
      <DataTable
        path="backups"
        :columns="backupColumns"
        :refresh-key="refreshKey"
        @row-click="selected = $event"
        ><template #cell-id="{ row }"
          ><button class="table-primary-button" @click.stop="selected = row">
            {{ text(row.id) }}
          </button></template
        ><template #cell-status="{ row }"
          ><StatusBadge :value="row.status" /></template
      ></DataTable>
      <div class="backup-selected">
        <span>所选备份：{{ backupLabel || "尚未选择" }}</span>
        <div>
          <el-button
            :disabled="
              !selected ||
              !backupCapabilities?.verifyEnabled ||
              mutation.pending.value
            "
            @click="runBackup('verify')"
            >验证完整性</el-button
          ><el-button
            type="warning"
            plain
            :disabled="
              !selected ||
              !backupCapabilities?.restoreTestEnabled ||
              mutation.pending.value
            "
            @click="restoreDialog = true"
            >运行恢复测试</el-button
          >
        </div>
      </div>
      <p class="security-caption">
        恢复测试应在隔离环境中进行，不会覆盖线上数据。生产恢复不包含在此操作中。
      </p></template
    >
    <section v-else class="credential-panel">
      <div class="credential-icon"><KeyRound :size="19" /></div>
      <div class="credential-copy">
        <h2>管理员登录凭据</h2>
        <p>更新当前账号密码。保存后可根据身份提供方策略重新验证登录。</p>
      </div>
      <el-button @click="passwordOpen = true">修改密码</el-button>
      <div class="credential-note">
        <ShieldCheck :size="15" /><span
          >平台统一身份仍由组织身份提供方负责；此表单仅提交给受保护的管理员密码接口。</span
        >
      </div>
    </section>
    <ReasonDialog
      v-model="restoreDialog"
      title="运行备份恢复测试"
      :target="backupLabel"
      description="这将运行一次恢复测试作业。请确认目标备份及其校验状态。此操作仅在隔离环境验证，不会覆盖线上数据。"
      :pending="mutation.pending.value"
      :require-reason="false"
      :confirmation="String(selected?.id || '')"
      confirm-label="开始隔离恢复测试"
      @confirm="runBackup('restore-test')"
    /><el-dialog
      v-model="passwordOpen"
      title="修改管理员密码"
      width="500px"
      :close-on-click-modal="false"
      destroy-on-close
      ><el-alert
        v-if="passwordError"
        :title="passwordError"
        type="error"
        show-icon
        :closable="false"
        class="form-alert"
      /><el-form label-position="top" autocomplete="off"
        ><el-form-item label="当前密码" required
          ><el-input
            v-model="password.currentPassword"
            type="password"
            show-password
            autocomplete="current-password" /></el-form-item
        ><el-form-item label="新密码" required
          ><el-input
            v-model="password.newPassword"
            type="password"
            show-password
            autocomplete="new-password"
          />
          <div class="form-hint" :class="{ valid: passwordRules }">
            至少 8 位，且两次输入一致
          </div></el-form-item
        ><el-form-item label="确认新密码" required
          ><el-input
            v-model="password.confirmation"
            type="password"
            show-password
            autocomplete="new-password" /></el-form-item></el-form
      ><template #footer
        ><el-button @click="passwordOpen = false">取消</el-button
        ><el-button
          type="primary"
          :loading="mutation.pending.value"
          :disabled="
            !password.currentPassword || !passwordRules || !passwordsMatch
          "
          @click="changePassword"
          >更新密码</el-button
        ></template
      ></el-dialog
    >
  </div>
</template>
