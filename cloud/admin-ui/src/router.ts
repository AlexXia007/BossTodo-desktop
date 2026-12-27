import { createRouter, createWebHistory } from "vue-router";
import { h } from "vue";
import { RouterView } from "vue-router";
import AdminShell from "./components/AdminShell.vue";
import LoginPage from "./pages/LoginPage.vue";
import OverviewPage from "./pages/OverviewPage.vue";
import UsersPage from "./pages/UsersPage.vue";
import UserDetailPage from "./pages/UserDetailPage.vue";
import DevicesPage from "./pages/DevicesPage.vue";
import AgentsPage from "./pages/AgentsPage.vue";
import SyncPage from "./pages/SyncPage.vue";
import RemindersPage from "./pages/RemindersPage.vue";
import ReleasesPage from "./pages/ReleasesPage.vue";
import SystemPage from "./pages/SystemPage.vue";

export function createAdminRouter() {
  return createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes: [
      {
        path: "/login",
        name: "login",
        component: LoginPage,
        meta: { public: true },
      },
      {
        path: "/",
        component: AdminShell,
        children: [
          { path: "", component: OverviewPage, meta: { title: "运营总览" } },
          { path: "users", component: UsersPage, meta: { title: "用户" } },
          {
            path: "users/:id",
            component: UserDetailPage,
            meta: { title: "用户详情" },
          },
          { path: "devices", component: DevicesPage, meta: { title: "设备" } },
          {
            path: "agents",
            component: AgentsPage,
            meta: { title: "Agent 授权" },
          },
          { path: "sync", component: SyncPage, meta: { title: "同步运维" } },
          {
            path: "reminders",
            component: RemindersPage,
            meta: { title: "提醒投递" },
          },
          {
            path: "releases",
            component: ReleasesPage,
            meta: { title: "版本发布" },
          },
          {
            path: "system",
            component: SystemPage,
            meta: { title: "审计与备份" },
          },
        ],
      },
      { path: "/:pathMatch(.*)*", redirect: "/" },
    ],
  });
}
