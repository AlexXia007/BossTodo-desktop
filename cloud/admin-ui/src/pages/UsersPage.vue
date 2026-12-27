<script setup lang="ts">
import { computed, reactive, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import { ExternalLink, KeyRound, Pencil, Power, RotateCcw } from "@lucide/vue";
import DataTable from "../components/DataTable.vue";
import PageHeader from "../components/PageHeader.vue";
import ReasonDialog from "../components/ReasonDialog.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { useMutation } from "../composables/useMutation";
import { date, field, text, validTimezone } from "../utils/display";
import type { DataRow } from "../types";
const columns = [
  { key: "id", label: "用户 ID", minWidth: 180 },
  { key: "profile.displayName", label: "昵称", minWidth: 155, sortable: true },
  { key: "username", label: "登录账号", minWidth: 170, sortable: true },
  { key: "profile.email", label: "邮箱", minWidth: 185, sortable: true },
  { key: "profile.phone", label: "手机号", minWidth: 135 },
  { key: "status", label: "状态", width: 120, kind: "status" as const },
  {
    key: "stats.lastSeenAt",
    label: "最近活跃",
    minWidth: 155,
    kind: "date" as const,
    sortable: true,
  },
  {
    key: "createdAt",
    label: "注册时间",
    minWidth: 155,
    kind: "date" as const,
    sortable: true,
  },
];
const refreshKey = shallowRef(0);
const mutation = useMutation();
const profileOpen = shallowRef(false);
const profileUser = shallowRef<DataRow | null>(null);
const profileSaving = shallowRef(false);
const profileError = shallowRef("");
const profile = reactive({
  displayName: "",
  avatarUrl: "",
  phone: "",
  email: "",
  timezone: "",
});
const passwordOpen = shallowRef(false);
const passwordUser = shallowRef<DataRow | null>(null);
const temporaryPassword = shallowRef("");
const passwordReveal = shallowRef(false);
const statusOpen = shallowRef(false);
const statusUser = shallowRef<DataRow | null>(null);
const statusReason = shallowRef("");
const nextStatus = computed(() =>
  statusUser.value?.status === "disabled" ? "active" : "disabled",
);
const changeReason = computed(() =>
  statusUser.value
    ? `${text(statusUser.value.profile?.displayName)} · ${nextStatus.value === "disabled" ? "禁用账号" : "恢复账号"}`
    : "",
);
function openProfile(row: DataRow) {
  profileUser.value = row;
  const value = (row.profile || {}) as DataRow;
  Object.assign(profile, {
    displayName: value.displayName || "",
    avatarUrl: value.avatarUrl || "",
    phone: value.phone || "",
    email: value.email || "",
    timezone: value.timezone || "Asia/Shanghai",
  });
  profileError.value = "";
  profileOpen.value = true;
}
async function saveProfile() {
  if (
    !profileUser.value ||
    !profile.displayName.trim() ||
    !validTimezone(profile.timezone.trim())
  ) {
    profileError.value = "请填写显示名称和有效的 IANA 时区。";
    return;
  }
  profileSaving.value = true;
  profileError.value = "";
  const result = await mutation.mutate(
    `users/${encodeURIComponent(String(profileUser.value.id))}/profile`,
    {
      method: "PATCH",
      body: {
        displayName: profile.displayName.trim(),
        avatarUrl: profile.avatarUrl.trim(),
        phone: profile.phone.trim(),
        email: profile.email.trim(),
        timezone: profile.timezone.trim(),
      },
    },
    "更新用户资料",
  );
  profileSaving.value = false;
  if (result) {
    profileOpen.value = false;
    refreshKey.value++;
  } else profileError.value = mutation.error.value;
}
function openPassword(row: DataRow) {
  passwordUser.value = row;
  temporaryPassword.value = "";
  passwordReveal.value = false;
  passwordOpen.value = true;
}
async function resetPassword() {
  if (!passwordUser.value) return;
  const result = await mutation.mutate<DataRow>(
    `users/${encodeURIComponent(String(passwordUser.value.id))}/password-reset`,
    { method: "POST", body: {} },
    "重置用户密码",
  );
  const value = result?.temporaryPassword;
  if (typeof value === "string" && value) {
    temporaryPassword.value = value;
    passwordReveal.value = true;
  } else if (result) passwordOpen.value = false;
}
function openStatus(row: DataRow) {
  statusUser.value = row;
  statusReason.value = "";
  statusOpen.value = true;
}
async function updateStatus(reason: string) {
  if (!statusUser.value) return;
  const result = await mutation.mutate(
    `users/${encodeURIComponent(String(statusUser.value.id))}/status`,
    { method: "POST", body: { status: nextStatus.value, reason } },
    "更新账号状态",
  );
  if (result) {
    statusOpen.value = false;
    refreshKey.value++;
  }
}
async function copied() {
  if (!temporaryPassword.value) return;
  try {
    await navigator.clipboard.writeText(temporaryPassword.value);
  } catch {
    mutation.error.value = "复制失败，请选中临时密码手动复制。";
  }
}
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="用户"
      eyebrow="ACCOUNTS"
      subtitle="账号状态、资料与访问权限"
      ></PageHeader
    ><DataTable
      path="users"
      :columns="columns"
      :filters="[
        { value: 'active', label: '正常' },
        { value: 'disabled', label: '已禁用' },
      ]"
      :refresh-key="refreshKey"
      action-width="168"
      ><template #cell-profile.displayName="{ row }"
        ><el-avatar :size="28" :src="String(row.profile?.avatarUrl || '')">{{ String(row.profile?.displayName || row.username || '?').slice(0, 1).toUpperCase() }}</el-avatar><RouterLink
          :to="`/users/${encodeURIComponent(String(row.id))}`"
          class="table-primary-link"
          @click.stop
          >{{
            text(row.profile?.displayName || row.username || row.id)
          }}</RouterLink
        ><span v-if="row.profile?.phone" class="table-secondary">{{
          text(row.profile.phone)
        }}</span></template
      ><template #cell-status="{ row }"
        ><StatusBadge :value="row.status" /><span v-if="row.registrationState && row.registrationState !== 'ready'" class="table-secondary"><StatusBadge :value="row.registrationState" /></span></template
      ><template #actions="{ row }"
        ><el-tooltip content="查看用户详情"
          ><RouterLink
            :to="`/users/${encodeURIComponent(String(row.id))}`"
            class="table-icon-link"
            aria-label="查看用户详情"
            @click.stop
            ><ExternalLink :size="15" /></RouterLink></el-tooltip
        ><el-tooltip content="编辑用户资料"
          ><button
            class="table-icon-link"
            aria-label="编辑用户资料"
            @click="openProfile(row)"
          >
            <Pencil :size="15" /></button></el-tooltip
        ><el-tooltip content="重置登录密码"
          ><button
            class="table-icon-link"
            aria-label="重置登录密码"
            @click="openPassword(row)"
          >
            <KeyRound :size="15" /></button></el-tooltip
        ><el-tooltip
          :content="row.status === 'disabled' ? '恢复账号' : '禁用账号'"
          ><button
            class="table-icon-link"
            :class="{ 'danger-link': row.status !== 'disabled' }"
            :aria-label="row.status === 'disabled' ? '恢复账号' : '禁用账号'"
            @click="openStatus(row)"
          >
            <RotateCcw v-if="row.status === 'disabled'" :size="15" /><Power
              v-else
              :size="15"
            /></button></el-tooltip></template
    ></DataTable>
    <el-dialog
      v-model="profileOpen"
      title="编辑用户资料"
      width="560px"
      destroy-on-close
      ><el-alert
        v-if="profileError"
        :title="profileError"
        type="error"
        show-icon
        :closable="false"
        class="form-alert"
      /><el-form label-position="top"
        ><el-form-item label="显示名称" required
          ><el-input
            v-model="profile.displayName"
            maxlength="80" /></el-form-item
        ><el-form-item label="头像地址"
          ><el-input v-model="profile.avatarUrl" maxlength="2048"
        /></el-form-item>
        <div class="form-grid">
          <el-form-item label="联系电话"
            ><el-input v-model="profile.phone" maxlength="60" /></el-form-item
          ><el-form-item label="邮箱"
            ><el-input v-model="profile.email" type="email" maxlength="254"
          /></el-form-item>
        </div>
        <el-form-item label="时区" required
          ><el-input
            v-model="profile.timezone"
            placeholder="Asia/Shanghai"
            autocomplete="off" /></el-form-item></el-form
      ><template #footer
        ><el-button @click="profileOpen = false">取消</el-button
        ><el-button type="primary" :loading="profileSaving" @click="saveProfile"
          >保存资料</el-button
        ></template
      ></el-dialog
    >
    <el-dialog
      v-model="passwordOpen"
      :title="passwordReveal ? '临时密码' : '重置登录密码'"
      width="480px"
      :close-on-click-modal="false"
      :show-close="!mutation.pending.value"
      destroy-on-close
      ><template v-if="!passwordReveal"
        ><p class="dialog-description">
          将立即重置该用户的登录凭据。新密码只在本次显示，请按组织安全流程单独交付。
        </p>
        <p class="dialog-target">
          {{
            text(passwordUser?.profile?.displayName || passwordUser?.username)
          }}
        </p></template
      ><template v-else
        ><el-alert
          title="临时密码只显示一次。关闭后不可再次读取，请在安全渠道单独交付。"
          type="warning"
          :closable="false"
          show-icon
        />
        <div class="one-time-secret">
          <code>{{ temporaryPassword }}</code
          ><el-button text @click="copied">复制</el-button>
        </div></template
      ><template #footer
        ><el-button
          v-if="!passwordReveal"
          :disabled="mutation.pending.value"
          @click="passwordOpen = false"
          >取消</el-button
        ><el-button
          v-if="!passwordReveal"
          type="danger"
          :loading="mutation.pending.value"
          @click="resetPassword"
          >重置密码</el-button
        ><el-button v-else type="primary" @click="passwordOpen = false"
          >已安全交付并关闭</el-button
        ></template
      ></el-dialog
    >
    <ReasonDialog
      v-model="statusOpen"
      :title="nextStatus === 'disabled' ? '禁用用户账号' : '恢复用户账号'"
      :target="changeReason"
      :description="
        nextStatus === 'disabled'
          ? '停用后将阻止登录、同步、Agent 调用和后续提醒投递。已有资料保留，原登录会话将撤销。'
          : '恢复后用户可重新登录。已撤销的凭据不会恢复，停用期间的提醒不会集中补发。'
      "
      :pending="mutation.pending.value"
      :danger="nextStatus === 'disabled'"
      :confirm-label="nextStatus === 'disabled' ? '禁用账号' : '恢复账号'"
      @confirm="updateStatus"
    />
  </div>
</template>
