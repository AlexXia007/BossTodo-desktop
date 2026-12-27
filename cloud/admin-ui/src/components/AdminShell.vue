<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, shallowRef } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import {
  Activity,
  BellRing,
  Boxes,
  ChevronRight,
  CircleUserRound,
  Clock3,
  Gauge,
  GitCompareArrows,
  KeyRound,
  LaptopMinimal,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Users,
  X,
} from "@lucide/vue";
import { api, errorText } from "../api/client";
import {
  clearJobs,
  jobRevision,
  jobs,
  refreshJob,
  terminal,
} from "../composables/useJobs";
import { useMutation } from "../composables/useMutation";
import type { DataRow, Session } from "../types";
import { sessionKey } from "../session";
import { adminPath } from "../utils/paths";
import StatusBadge from "./StatusBadge.vue";

const session = inject(sessionKey);
if (!session?.value) throw new Error("管理员会话未完成验证");
const admin = computed(() => session.value!);
const route = useRoute();
const router = useRouter();
const mutation = useMutation();
const collapsed = shallowRef(false);
const mobileOpen = shallowRef(false);
const jobsOpen = shallowRef(false);
const logoutBusy = shallowRef(false);
const jobError = shallowRef("");
const jobSyncing = shallowRef(false);
let jobPoller: ReturnType<typeof setInterval> | undefined;
const nav = [
  { group: "概览", items: [{ label: "运营总览", to: "/", icon: Gauge }] },
  {
    group: "用户与接入",
    items: [
      { label: "用户", to: "/users", icon: Users },
      { label: "设备", to: "/devices", icon: LaptopMinimal },
      { label: "Agent 授权", to: "/agents", icon: KeyRound },
    ],
  },
  {
    group: "同步与提醒",
    items: [
      { label: "同步运维", to: "/sync", icon: GitCompareArrows },
      { label: "提醒投递", to: "/reminders", icon: BellRing },
    ],
  },
  {
    group: "发布与安全",
    items: [
      { label: "版本发布", to: "/releases", icon: Boxes },
      { label: "审计与备份", to: "/system", icon: ShieldCheck },
    ],
  },
];
const title = computed(
  () =>
    [
      ...nav.flatMap((section) => section.items),
      { label: "用户详情", to: "/users/", icon: CircleUserRound },
    ].find((item) =>
      item.to !== "/" ? route.path.startsWith(item.to) : route.path === "/",
    )?.label || "管理控制台",
);
const activeJobs = computed(() =>
  jobs.value.filter((job) => !terminal(job.status)),
);
function onExpired() {
  clearJobs();
  void router.replace({ name: "login", query: { expired: "1" } });
}
onMounted(() => {
  window.addEventListener("admin:session-expired", onExpired);
  void syncJobs();
  jobPoller = setInterval(() => {
    void syncJobs();
  }, 5000);
});
onUnmounted(() => {
  window.removeEventListener("admin:session-expired", onExpired);
  if (jobPoller) clearInterval(jobPoller);
});
async function syncJobs() {
  if (jobSyncing.value) return;
  const targets = activeJobs.value.slice(0, 8);
  if (!targets.length) return;
  jobSyncing.value = true;
  const controller = new AbortController();
  try {
    await Promise.all(
      targets.map((job) => refreshJob(job.id, controller.signal)),
    );
  } finally {
    jobSyncing.value = false;
  }
}
async function logout() {
  logoutBusy.value = true;
  try {
    await api("logout", { method: "POST" });
  } catch (error) {
    if (!errorText(error).includes("登录已过期"))
      mutation.error.value = errorText(error);
  }
  clearJobs();
  location.assign(adminPath("auth/login"));
}
</script>
<template>
  <div class="admin-shell" :class="{ 'rail-collapsed': collapsed }">
    <aside
      class="sidebar"
      :class="{ 'mobile-open': mobileOpen }"
      aria-label="管理导航"
    >
      <div class="brand">
        <div class="brand-mark">M</div>
        <div v-if="!collapsed" class="brand-copy">
          <strong>BossTodo</strong><span>管理员控制台</span>
        </div>
        <button
          class="icon-button rail-toggle"
          type="button"
          :aria-label="collapsed ? '展开导航' : '收起导航'"
          @click="collapsed = !collapsed"
        >
          <PanelLeftClose v-if="!collapsed" :size="16" /><PanelLeftOpen
            v-else
            :size="16"
          />
        </button>
      </div>
      <nav class="nav-groups">
        <section v-for="section in nav" :key="section.group" class="nav-group">
          <h2 v-if="!collapsed">{{ section.group }}</h2>
          <RouterLink
            v-for="item in section.items"
            :key="item.to"
            :to="item.to"
            class="nav-link"
            :class="{
              'nav-active':
                item.to === '/'
                  ? route.path === '/'
                  : route.path.startsWith(item.to),
            }"
            :aria-label="item.label"
            :title="collapsed ? item.label : undefined"
            @click="mobileOpen = false"
            ><component :is="item.icon" :size="18" :stroke-width="1.8" /><span
              v-if="!collapsed"
              >{{ item.label }}</span
            ><ChevronRight
              v-if="!collapsed && route.path === item.to"
              class="nav-chevron"
              :size="14"
          /></RouterLink>
        </section>
      </nav>
      <div class="sidebar-bottom">
        <div v-if="!collapsed" class="account-summary">
          <div class="account-avatar">
            {{ admin.admin.username.slice(0, 1).toUpperCase() }}
          </div>
          <div class="account-copy">
            <strong>{{ admin.admin.username }}</strong
            ><span>系统管理员</span>
          </div>
          <button
            class="icon-button"
            type="button"
            aria-label="退出登录"
            @click="logout"
          >
            <LogOut :size="16" />
          </button>
        </div>
        <button
          v-else
          class="icon-button collapsed-logout"
          aria-label="退出登录"
          @click="logout"
        >
          <LogOut :size="16" />
        </button>
      </div>
    </aside>
    <div v-if="mobileOpen" class="mobile-scrim" @click="mobileOpen = false" />
    <div class="main-column">
      <header class="topbar">
        <button
          class="icon-button mobile-menu"
          aria-label="打开导航"
          @click="mobileOpen = !mobileOpen"
        >
          <Menu v-if="!mobileOpen" :size="19" /><X v-else :size="19" />
        </button>
        <div class="breadcrumbs">
          <span>管理控制台</span><ChevronRight :size="14" /><strong>{{
            title
          }}</strong>
        </div>
        <div class="topbar-actions">
          <button
            class="jobs-trigger"
            :class="{ 'has-jobs': activeJobs.length }"
            aria-label="后台作业"
            @click="jobsOpen = !jobsOpen"
          >
            <Clock3 :size="16" /><span>后台作业</span
            ><span v-if="activeJobs.length" class="jobs-count">{{
              activeJobs.length
            }}</span></button
          ><span class="topbar-divider" /><span class="admin-label"
            ><CircleUserRound :size="16" />{{ admin.admin.username }}</span
          >
        </div>
      </header>
      <div
        v-if="jobsOpen"
        class="jobs-panel"
        role="region"
        aria-label="后台作业"
      >
        <div class="jobs-heading">
          <strong>后台作业</strong
          ><button class="text-button" @click="syncJobs">刷新状态</button>
        </div>
        <div v-if="!jobs.length" class="empty-note">暂无后台作业</div>
        <div v-for="job in jobs" :key="job.id" class="job-row">
          <span class="job-name">{{ job.label }}</span
          ><StatusBadge :value="job.status" /><el-progress
            v-if="job.progress !== undefined && !terminal(job.status)"
            :percentage="job.progress"
            :stroke-width="5"
            :show-text="false"
          /><span v-if="jobError || job.error" class="job-error">{{
            job.error || jobError
          }}</span
          ><span v-if="job.status === 'failed'" class="jobs-note">请回到对应页面核对原因后重新发起。</span>
        </div>
        <p v-if="jobRevision" class="jobs-note">后台作业状态已更新</p>
      </div>
      <main class="content-main"><RouterView /></main>
      <footer class="app-footer">
        <span>BossTodo Cloud Admin</span><span>安全管理 · 操作全程留痕</span>
      </footer>
    </div>
  </div>
</template>
