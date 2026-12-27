<script setup lang="ts">
import { computed, onMounted, shallowRef } from "vue";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BellRing,
  ChevronRight,
  CircleAlert,
  Clock3,
  GitCompareArrows,
  LaptopMinimal,
  RefreshCw,
  Users,
} from "@lucide/vue";
import { RouterLink } from "vue-router";
import { api, errorText } from "../api/client";
import { date, field, text } from "../utils/display";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";
import type { DataRow } from "../types";

interface OverviewData extends DataRow {
  metrics?: DataRow;
  recentAudit?: DataRow[];
  recentOperations?: DataRow[];
  system?: DataRow;
}
const overview = shallowRef<OverviewData | null>(null);
const error = shallowRef("");
const loading = shallowRef(false);
const live = shallowRef(false);
const values = computed(() => overview.value?.metrics || overview.value || {});
const metrics = computed(() => [
  {
    label: "用户总数",
    value: text(values.value.totalUsers ?? values.value.users),
    icon: Users,
    href: "/users",
    tone: "green",
    delta: values.value.userGrowth,
  },
  {
    label: "7 天活跃设备",
    value: text(values.value.activeDevices ?? values.value.devices),
    icon: LaptopMinimal,
    href: "/devices",
    tone: "blue",
    delta: values.value.deviceGrowth,
  },
  {
    label: "同步冲突",
    value: text(values.value.openConflicts ?? values.value.syncConflicts),
    icon: GitCompareArrows,
    href: "/sync",
    tone: "amber",
    delta: undefined,
  },
  {
    label: "失败提醒",
    value: text(values.value.failedReminders ?? values.value.reminderFailures),
    icon: BellRing,
    href: "/reminders",
    tone: "rose",
    delta: undefined,
  },
]);
const audits = computed(() => overview.value?.recentAudit || []);
const operations = computed(() => overview.value?.recentOperations || []);
async function load() {
  loading.value = true;
  error.value = "";
  try {
    overview.value = await api<OverviewData>("overview");
    live.value = true;
  } catch (cause) {
    overview.value = null;
    error.value = errorText(cause);
    live.value = false;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="运营总览"
      eyebrow="OVERVIEW"
      subtitle="关键指标与待处理事项"
      ><el-button :icon="RefreshCw" :loading="loading" @click="load"
        >刷新</el-button
      ></PageHeader
    ><el-alert
      v-if="error"
      :title="error"
      type="error"
      show-icon
      :closable="false"
    />
    <div class="overview-meta">
      <span
        ><span class="live-dot" :class="{ offline: !live }" />{{
          live ? "实时数据" : "数据暂不可用"
        }}</span
      ><span
        >上次更新
        {{ overview?.updatedAt ? date(overview.updatedAt) : "—" }}</span
      >
    </div>
    <section class="metric-grid" aria-label="运营关键指标">
      <RouterLink
        v-for="metric in metrics"
        :key="metric.label"
        :to="metric.href"
        class="metric-item"
        ><div class="metric-heading">
          <span>{{ metric.label }}</span
          ><span class="metric-icon" :class="metric.tone"
            ><component :is="metric.icon" :size="17"
          /></span>
        </div>
        <div class="metric-value">{{ metric.value }}</div>
        <div class="metric-foot">
          <template v-if="metric.delta !== undefined"
            ><ArrowUpRight
              v-if="Number(metric.delta) >= 0"
              :size="14"
            /><ArrowDownRight v-else :size="14" />{{
              text(metric.delta)
            }}较昨日</template
          ><span v-else>&nbsp;</span
          ><ArrowRight class="metric-arrow" :size="15" /></div
      ></RouterLink>
    </section>
    <div class="overview-grid">
      <section class="overview-section">
        <header class="section-heading">
          <div>
            <Activity :size="17" />
            <h2>近期运营动态</h2>
          </div>
          <RouterLink to="/system" class="section-link"
            >完整审计<ChevronRight :size="14"
          /></RouterLink>
        </header>
        <div v-if="!audits.length && !loading" class="empty-note">
          {{ live ? "暂无近期审计记录" : "加载后显示最新审计活动" }}
        </div>
        <div
          v-for="(item, index) in audits.slice(0, 8)"
          :key="String(item.id || index)"
          class="activity-row"
        >
          <span class="activity-mark"
            ><CircleAlert
              v-if="
                ['failed', 'denied', 'rejected'].includes(String(item.status))
              "
              :size="15" /><Activity v-else :size="15"
          /></span>
          <div class="activity-copy">
            <strong>{{ text(item.action || item.event || item.type) }}</strong
            ><span
              >{{
                text(
                  field(item, "admin.username") || item.actor || item.username,
                )
              }}
              · {{ text(item.resource || item.target) }}</span
            >
          </div>
          <time>{{ date(item.createdAt || item.timestamp) }}</time>
        </div>
      </section>
      <section class="overview-section">
        <header class="section-heading">
          <div>
            <Clock3 :size="17" />
            <h2>待处理与健康状态</h2>
          </div>
          <RouterLink to="/sync" class="section-link"
            >查看运维<ChevronRight :size="14"
          /></RouterLink>
        </header>
        <div class="health-list">
          <div class="health-row">
            <div class="health-icon amber"><GitCompareArrows :size="16" /></div>
            <div class="health-copy">
              <strong>待解决同步冲突</strong><span>需要管理员检查并处理</span>
            </div>
            <StatusBadge
              :value="
                !live ? 'unknown' : Number(values.openConflicts ?? values.syncConflicts)
                  ? 'unresolved'
                  : 'healthy'
              "
            />
          </div>
          <div class="health-row">
            <div class="health-icon rose"><BellRing :size="16" /></div>
            <div class="health-copy">
              <strong>提醒投递失败</strong
              ><span>仅对可安全重试记录开放操作</span>
            </div>
            <StatusBadge
              :value="
                !live ? 'unknown' : Number(values.failedReminders ?? values.reminderFailures)
                  ? 'failed'
                  : 'healthy'
              "
            />
          </div>
          <div class="health-row">
            <div class="health-icon green"><LaptopMinimal :size="16" /></div>
            <div class="health-copy">
              <strong>服务状态</strong
              ><span>{{
                text(overview?.system?.status || overview?.system?.health)
              }}</span>
            </div>
            <StatusBadge
              :value="
                overview?.system?.status ||
                overview?.system?.health ||
                'unknown'
              "
            />
          </div>
        </div>
        <h3 class="subsection-title">近期后台作业</h3>
        <div v-if="!operations.length && !loading" class="empty-note compact">
          暂无后台作业
        </div>
        <RouterLink
          v-for="(item, index) in operations.slice(0, 4)"
          :key="String(item.id || index)"
          to="/system"
          class="operation-row"
          ><span>{{ text(item.type || item.action) }}</span
          ><StatusBadge :value="item.status" /><time>{{
            date(item.createdAt)
          }}</time></RouterLink
        >
      </section>
    </div>
  </div>
</template>
