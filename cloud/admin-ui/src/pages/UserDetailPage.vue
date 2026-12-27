<script setup lang="ts">
import { computed, onUnmounted, reactive, shallowRef, watch } from "vue";
import { useRoute, RouterLink } from "vue-router";
import {
  ClipboardCheck,
  Clock3,
  KeyRound,
  LaptopMinimal,
  ShieldAlert,
  Users,
  XCircle,
} from "@lucide/vue";
import { api, entityPath } from "../api/client";
import DataTable from "../components/DataTable.vue";
import KeyValues from "../components/KeyValues.vue";
import PageHeader from "../components/PageHeader.vue";
import ReasonDialog from "../components/ReasonDialog.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { useMutation } from "../composables/useMutation";
import { date, field, text } from "../utils/display";
import type { DataRow, UserDetail } from "../types";

const route = useRoute();
const mutation = useMutation();
const user = shallowRef<UserDetail | null>(null);
const loading = shallowRef(false);
const loadError = shallowRef("");
const passwordDialog = shallowRef(false);
const passwordConfirmDialog = shallowRef(false);
const temporaryPassword = shallowRef("");
const revokeDialog = shallowRef(false);
const revokeItem = shallowRef<DataRow | null>(null);
const activeTab = shallowRef("profile");
const grantDialog = shallowRef(false);
const grantReason = shallowRef("");
const grantId = shallowRef("");
const grantExpires = shallowRef<number | null>(null);
const grantRemaining = shallowRef(0);
const grantLoading = shallowRef(false);
const grantError = shallowRef("");
const grantType = shallowRef<"tasks" | "contacts" | "memories">("tasks");
const content = shallowRef<DataRow[]>([]);
const contentTotal = shallowRef(0);
const contentPage = shallowRef(1);
const profile = reactive({
  displayName: "",
  avatarUrl: "",
  phone: "",
  email: "",
  timezone: "Asia/Shanghai",
});
let timer: ReturnType<typeof setInterval> | undefined;
const userId = computed(() => String(route.params.id || ""));
const title = computed(
  () =>
    user.value?.profile?.displayName ||
    user.value?.account?.username ||
    userId.value,
);
const revokeTitle = computed(() =>
  revokeItem.value?.kind === "agent" ? "撤销 Agent 授权" : "撤销设备会话",
);
const revokeDescription = computed(() =>
  revokeItem.value?.kind === "agent"
    ? "撤销后该 Agent 将无法继续访问该用户数据。"
    : "撤销后该设备的当前会话将立即失效。",
);
const profileFields = [
  { key: "displayName", label: "显示名称" },
  { key: "avatarUrl", label: "头像地址" },
  { key: "phone", label: "联系电话" },
  { key: "email", label: "邮箱" },
  { key: "timezone", label: "时区" },
];
const accountFields = [
  { key: "id", label: "用户 ID" },
  { key: "username", label: "登录账号" },
  { key: "onboarded", label: "已完成初始化" },
  { key: "status", label: "账号状态" },
  { key: "createdAt", label: "注册时间", kind: "date" as const },
  { key: "updatedAt", label: "更新时间", kind: "date" as const },
];
const identityFields = [
  { key: "subject", label: "身份主体" },
  { key: "issuer", label: "身份提供方" },
  { key: "email", label: "登录邮箱" },
  { key: "emailVerified", label: "邮箱已验证" },
  { key: "lastLoginAt", label: "最近登录", kind: "date" as const },
];
const spaceFields = [
  { key: "id", label: "空间 ID" },
  { key: "name", label: "空间名称" },
  { key: "createdAt", label: "创建时间", kind: "date" as const },
];
const statsFields = [
  { key: "taskCount", label: "任务", kind: "number" as const },
  { key: "contactCount", label: "联系人", kind: "number" as const },
  { key: "memoryCount", label: "秘书记忆", kind: "number" as const },
  { key: "deviceCount", label: "设备", kind: "number" as const },
  { key: "agentCount", label: "Agent", kind: "number" as const },
];
const deviceColumns = [
  { key: "name", label: "设备", minWidth: 150 },
  { key: "deviceId", label: "设备 ID", minWidth: 180 },
  { key: "status", label: "状态", width: 105, kind: "status" as const },
  {
    key: "lastSeenAt",
    label: "最近活动",
    minWidth: 150,
    kind: "date" as const,
  },
];
const agentColumns = [
  { key: "name", label: "Agent", minWidth: 150 },
  { key: "clientId", label: "客户端", minWidth: 150 },
  { key: "status", label: "状态", width: 105, kind: "status" as const },
  {
    key: "lastUsedAt",
    label: "最近使用",
    minWidth: 150,
    kind: "date" as const,
  },
];
const auditColumns = [
  { key: "action", label: "操作", minWidth: 160 },
  { key: "actor", label: "执行人", minWidth: 150 },
  { key: "resource", label: "目标", minWidth: 170 },
  { key: "status", label: "结果", width: 110, kind: "status" as const },
  { key: "createdAt", label: "时间", minWidth: 155, kind: "date" as const },
];
const syncExtra = computed(() => ({ accountId: userId.value }));
async function loadUser(id: string) {
  loading.value = true;
  loadError.value = "";
  user.value = null;
  try {
    const data = await api<UserDetail>(entityPath("users", id));
    user.value = data;
    Object.assign(profile, {
      displayName: data.profile?.displayName || "",
      avatarUrl: data.profile?.avatarUrl || "",
      phone: data.profile?.phone || "",
      email: data.profile?.email || "",
      timezone: data.profile?.timezone || "Asia/Shanghai",
    });
  } catch (error) {
    loadError.value =
      error instanceof Error ? error.message : "无法加载用户详情。";
  } finally {
    loading.value = false;
  }
}
watch(
  userId,
  (id) => {
    activeTab.value = "profile";
    resetGrant();
    void loadUser(id);
  },
  { immediate: true },
);
async function saveProfile() {
  if (!user.value) return;
  const result = await mutation.mutate(
    `users/${encodeURIComponent(userId.value)}/profile`,
    { method: "PATCH", body: { ...profile } },
    "更新用户资料",
  );
  if (result) await loadUser(userId.value);
}
async function resetPassword() {
  const result = await mutation.mutate<DataRow>(
    `users/${encodeURIComponent(userId.value)}/password-reset`,
    { method: "POST", body: {} },
    "重置用户密码",
  );
  if (
    typeof result?.temporaryPassword === "string" &&
    result.temporaryPassword
  ) {
    passwordConfirmDialog.value = false;
    temporaryPassword.value = result.temporaryPassword;
    passwordDialog.value = true;
  }
}
function askRevoke(row: DataRow, kind: "device" | "agent") {
  revokeItem.value = { ...row, kind };
  revokeDialog.value = true;
}
async function confirmRevoke(reason: string) {
  if (!revokeItem.value) return;
  const kind = revokeItem.value.kind as "device" | "agent";
  const resource =
    kind === "device"
      ? `devices/${encodeURIComponent(String(revokeItem.value.id))}/revoke`
      : `agents/${encodeURIComponent(String(revokeItem.value.id))}/revoke`;
  const result = await mutation.mutate(
    `users/${encodeURIComponent(userId.value)}/${resource}`,
    { method: "POST", body: { reason } },
    kind === "device" ? "撤销设备会话" : "撤销 Agent 授权",
  );
  if (result) {
    revokeDialog.value = false;
    await loadUser(userId.value);
  }
}
function resetGrant() {
  if (timer) clearInterval(timer);
  timer = undefined;
  grantId.value = "";
  grantExpires.value = null;
  grantRemaining.value = 0;
  content.value = [];
  contentTotal.value = 0;
  contentPage.value = 1;
}
async function revokeGrant() {
  if (!grantId.value) return;
  const result = await mutation.mutate(`${entityPath("users", userId.value)}/access-grants/${encodeURIComponent(grantId.value)}/revoke`, { method: "POST", body: {} }, "关闭内容查看权限");
  if(result) resetGrant();
}
function startGrantClock(expiresAt: string | number) {
  if (timer) clearInterval(timer);
  grantExpires.value = new Date(expiresAt).getTime();
  const tick = () => {
    grantRemaining.value = Math.max(
      0,
      Math.ceil(((grantExpires.value || 0) - Date.now()) / 1000),
    );
    if (!grantRemaining.value) {
      resetGrant();
      activeTab.value = "profile";
    }
  };
  tick();
  timer = setInterval(tick, 1000);
}
function loadContent(page = 1) {
  if (!grantId.value || !grantRemaining.value) return;
  contentPage.value = page;
  void fetchContent(page);
}
async function fetchContent(page: number) {
  if (!grantId.value || !grantRemaining.value) return;
  try {
    const result = await api<{ items: DataRow[]; total: number }>(
      `${entityPath("users", userId.value)}/content?grantId=${encodeURIComponent(grantId.value)}&type=${grantType.value}&page=${page}`,
    );
    if (!grantRemaining.value) return;
    content.value = result.items;
    contentTotal.value = result.total;
  } catch {
    content.value = [];
    contentTotal.value = 0;
  }
}
async function createGrant(reason: string) {
  grantLoading.value = true;
  grantError.value = "";
  try {
    const result = await api<{ id: string; expiresAt: string }>(
      `${entityPath("users", userId.value)}/access-grants`,
      { method: "POST", body: { reason } },
    );
    if (
      !result.id ||
      !result.expiresAt ||
      !Number.isFinite(new Date(result.expiresAt).getTime()) ||
      new Date(result.expiresAt).getTime() <= Date.now()
    )
      throw new Error("授权响应不完整或已过期，请联系管理员检查服务。");
    grantId.value = result.id;
    grantDialog.value = false;
    startGrantClock(result.expiresAt);
    activeTab.value = "sync";
    await fetchContent(1);
  } catch (error) {
    grantError.value =
      error instanceof Error ? error.message : "无法创建临时授权。";
  } finally {
    grantLoading.value = false;
  }
}
async function copiedPassword() {
  try {
    await navigator.clipboard.writeText(temporaryPassword.value);
  } catch {
    mutation.error.value = "复制失败，请选中临时密码手动复制。";
  }
}
function redact(row: DataRow) {
  const labels: Record<string, string> = {
    title: "标题", name: "姓名", status: "状态", due_at: "任务时间",
    start_at: "开始时间", end_at: "结束时间", description: "说明",
    content: "记忆内容", namespace: "记忆分类", key: "记忆名称", notes: "备注",
    phone: "手机号", email: "邮箱", updated_at: "更新时间",
  };
  return Object.entries(row).filter(([key]) => key in labels)
    .map(([key, value]) => ({ key, label: labels[key], value: value && typeof value === "object" ? JSON.stringify(value) : text(value) }));
}
onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>
<template>
  <div class="page-stack">
    <div class="back-row">
      <RouterLink to="/users" class="back-link"
        ><Users :size="15" />返回用户列表</RouterLink
      ><span v-if="user" class="identity-id">{{ user.account.id }}</span>
    </div>
    <PageHeader
      :title="title"
      eyebrow="USER ACCOUNT"
      subtitle="账号资料、安全凭据与关联设备"
      ><template #default
        ><StatusBadge
          v-if="user"
          :value="user.account.status" /></template></PageHeader
    ><el-alert
      v-if="loadError"
      :title="loadError"
      type="error"
      :closable="false"
      show-icon
    />
    <div v-loading="loading" class="user-detail-body">
      <template v-if="user"
        ><nav class="detail-tabs" aria-label="用户详情标签">
          <button
            v-for="tab in [
              { id: 'profile', label: '资料', icon: 'profile' },
              { id: 'security', label: '安全', icon: 'security' },
              {
                id: 'devices',
                label: `设备 ${user.devices.length}`,
                icon: 'devices',
              },
              {
                id: 'agents',
                label: `Agent ${user.agents.length}`,
                icon: 'agents',
              },
              { id: 'sync', label: '同步与内容', icon: 'sync' },
              { id: 'audit', label: '审计', icon: 'audit' },
            ]"
            :key="tab.id"
            type="button"
            class="detail-tab"
            :class="{ 'detail-tab-active': activeTab === tab.id }"
            @click="activeTab = tab.id"
          >
            <component
              :is="
                tab.id === 'devices'
                  ? LaptopMinimal
                  : tab.id === 'agents'
                    ? KeyRound
                    : tab.id === 'sync'
                      ? ClipboardCheck
                      : tab.id === 'audit'
                        ? Clock3
                        : tab.id === 'security'
                          ? ShieldAlert
                          : Users
              "
              :size="15"
            />{{ tab.label }}
          </button>
        </nav>
        <section v-if="activeTab === 'profile'" class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>基本资料</h2>
              <p>用户在 BossTodo 中的公开资料与区域设置</p>
            </div>
            <el-button type="primary" @click="saveProfile">保存修改</el-button>
          </div>
          <el-form label-position="top" class="profile-form"
            ><el-form-item label="显示名称"
              ><el-input
                v-model="profile.displayName"
                maxlength="80" /></el-form-item
            ><el-form-item label="头像地址"
              ><el-input v-model="profile.avatarUrl" maxlength="2048"
            /></el-form-item>
            <div class="form-grid">
              <el-form-item label="联系电话"
                ><el-input
                  v-model="profile.phone"
                  maxlength="60" /></el-form-item
              ><el-form-item label="邮箱"
                ><el-input v-model="profile.email" type="email" maxlength="254"
              /></el-form-item>
            </div>
            <el-form-item label="时区"
              ><el-input
                v-model="profile.timezone"
                placeholder="Asia/Shanghai" /></el-form-item
          ></el-form>
          <h3 class="detail-subheading">使用概况</h3>
          <KeyValues :data="user.stats" :fields="statsFields" />
        </section>
        <section v-else-if="activeTab === 'security'" class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>账号安全</h2>
              <p>身份提供方中的主账号与安全状态</p>
            </div>
          </div>
          <div class="detail-block">
            <h3>账号信息</h3>
            <KeyValues :data="user.account" :fields="accountFields" />
          </div>
          <div class="detail-block">
            <h3>身份验证</h3>
            <KeyValues :data="user.identity" :fields="identityFields" />
          </div>
          <div class="detail-block">
            <h3>登录会话</h3>
            <div v-if="user.sessions?.length" v-for="session in user.sessions" :key="String(session.id)" class="relation-row">
              <KeyRound :size="16" />
              <div><strong>{{ text(session.id) }}</strong><span>最近访问 {{ date(session.lastAccess) }} · {{ text(session.ipAddress) }}</span></div>
            </div>
            <div v-else class="empty-note">当前没有可显示的登录会话</div>
          </div>
          <div class="detail-block">
            <h3>微信关联</h3>
            <KeyValues
              v-if="user.wechat"
              :data="user.wechat"
              :fields="[
                { key: 'status', label: '关联状态' },
                { key: 'nickname', label: '昵称' },
                { key: 'linkedAt', label: '关联时间', kind: 'date' },
                { key: 'lastSeenAt', label: '最近活跃', kind: 'date' },
              ]"
            />
            <p v-else class="empty-note">未绑定微信</p>
          </div>
          <div class="security-actions">
            <el-button :icon="KeyRound" @click="passwordConfirmDialog = true"
              >重置登录凭据</el-button
            ><el-button type="warning" plain @click="$router.push('/users')"
              >在用户列表中管理账号状态</el-button
            >
          </div>
        </section>
        <section v-else-if="activeTab === 'devices'" class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>已登记设备</h2>
              <p>检查近期活动并按需撤销设备会话</p>
            </div>
          </div>
          <div
            v-for="device in user.devices"
            :key="String(device.id)"
            class="relation-row"
          >
            <LaptopMinimal :size="17" />
            <div>
              <strong>{{
                text(device.name || device.model || device.id)
              }}</strong
              ><span
                >{{ text(device.platform) }} · {{ text(device.appVersion) }} ·
                最近活动 {{ date(device.lastSeenAt) }}</span
              >
            </div>
            <StatusBadge :value="device.status" /><button
              class="text-button danger-text"
              @click="askRevoke(device, 'device')"
            >
              撤销
            </button>
          </div>
          <div v-if="!user.devices.length" class="empty-note">
            该用户暂无设备
          </div>
        </section>
        <section v-else-if="activeTab === 'agents'" class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>Agent 授权</h2>
              <p>显示授权来源和状态，不展示访问令牌</p>
            </div>
          </div>
          <div
            v-for="agent in user.agents"
            :key="String(agent.id)"
            class="relation-row"
          >
            <KeyRound :size="17" />
            <div>
              <strong>{{
                text(agent.name || agent.clientName || agent.id)
              }}</strong
              ><span
                >{{ text(agent.scopes) }} · 最近使用
                {{ date(agent.lastUsedAt) }}</span
              >
            </div>
            <StatusBadge :value="agent.status" /><button
              class="text-button danger-text"
              @click="askRevoke(agent, 'agent')"
            >
              撤销
            </button>
          </div>
          <div v-if="!user.agents.length" class="empty-note">
            该用户没有 Agent 授权
          </div>
        </section>
        <section v-else-if="activeTab === 'sync'" class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>同步与内容访问</h2>
              <p>同步记录仅供检查；内容访问需申请原因明确的限时授权</p>
            </div>
            <el-button type="warning" plain @click="grantDialog = true"
              >申请 15 分钟只读权限</el-button
            >
          </div>
          <KeyValues :data="user.stats" :fields="statsFields" />
          <div class="detail-block">
            <h3>所属空间</h3>
            <KeyValues :data="user.space" :fields="spaceFields" />
          </div>
          <div v-if="grantRemaining" class="grant-banner">
            <Clock3 :size="16" /><span
              >只读访问授权剩余
              <strong
                >{{ Math.floor(grantRemaining / 60) }}:{{
                  String(grantRemaining % 60).padStart(2, "0")
                }}</strong
              ></span
            ><button class="text-button" @click="revokeGrant">
              立即关闭权限
            </button>
          </div>
          <template v-if="grantRemaining"
            ><div class="content-toolbar">
              <el-radio-group v-model="grantType" @change="loadContent(1)"
                ><el-radio-button value="tasks">任务</el-radio-button
                ><el-radio-button value="contacts">联系人</el-radio-button
                ><el-radio-button value="memories"
                  >记忆</el-radio-button
                ></el-radio-group
              ><span
                >{{ contentTotal.toLocaleString("zh-CN") }} 条仅供只读查看</span
              >
            </div>
            <div v-if="!content.length" class="empty-note">
              当前类别没有可访问的记录
            </div>
            <div
              v-for="(row, index) in content"
              :key="String(row.id || index)"
              class="content-record"
            >
              <span
                v-for="item in redact(row).slice(0, 5)"
                :key="item.key"
                class="content-field"
                ><small>{{ item.label }}</small
                >{{ item.value }}</span
              >
            </div>
            <el-pagination
              v-if="contentTotal > 0"
              v-model:current-page="contentPage"
              :page-size="20"
              :total="contentTotal"
              layout="prev, pager, next"
              @current-change="loadContent"
          /></template>
        </section>
        <section v-else class="detail-content">
          <div class="detail-section-head">
            <div>
              <h2>用户审计记录</h2>
              <p>记录访问、资料变更和安全操作</p>
            </div>
          </div>
          <DataTable
            :path="`users/${encodeURIComponent(userId)}/audit`"
            :columns="auditColumns"
            :search="false"
            empty-text="暂无用户审计记录"
          /></section
      ></template>
    </div>
    <ReasonDialog
      v-model="revokeDialog"
      :title="revokeTitle"
      :target="
        text(revokeItem?.name || revokeItem?.clientName || revokeItem?.id)
      "
      :description="`${revokeDescription} 操作原因将写入审计记录。`"
      :pending="mutation.pending.value"
      danger
      @confirm="confirmRevoke"
    />
    <ReasonDialog
      v-model="grantDialog"
      title="申请内容只读权限"
      :target="title"
      description="仅用于本次运维排查。权限由服务端严格限制为 15 分钟，并且只允许读取；请勿复制或下载用户隐私内容。"
      :pending="grantLoading"
      confirm-label="申请 15 分钟访问"
      @confirm="createGrant"
      ><template #default
        ><el-alert
          v-if="grantError"
          :title="grantError"
          type="error"
          show-icon
          :closable="false" /></template
    ></ReasonDialog>
    <el-dialog
      v-model="passwordConfirmDialog"
      title="重置登录密码"
      :width="450"
      :close-on-click-modal="false"
    >
      <p>将重置 {{ title }} 的密码并撤销原登录会话。用户下次登录必须修改临时密码，Agent 授权需另行撤销。</p>
      <template #footer>
        <el-button @click="passwordConfirmDialog = false">取消</el-button>
        <el-button type="danger" :loading="mutation.pending.value" @click="resetPassword">确认重置</el-button>
      </template>
    </el-dialog>
    <el-dialog
      v-model="passwordDialog"
      title="临时登录密码"
      :width="450"
      :close-on-click-modal="false"
      @closed="temporaryPassword = ''"
      ><el-alert
        title="此临时密码只显示一次。请通过安全渠道交付，并关闭窗口。"
        type="warning"
        show-icon
        :closable="false"
      />
      <div class="one-time-secret">
        <code>{{ temporaryPassword }}</code
        ><el-button text @click="copiedPassword">复制</el-button>
      </div>
      <template #footer
        ><el-button type="primary" @click="passwordDialog = false"
          >已交付并关闭</el-button
        ></template
      ></el-dialog
    >
  </div>
</template>
