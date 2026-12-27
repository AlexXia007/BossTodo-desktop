import { createApp, h, provide, shallowRef } from "vue";
import ElementPlus from "element-plus";
import { RouterView } from "vue-router";
import { createAdminRouter } from "./router";
import { getSession } from "./api/client";
import { clearJobs } from "./composables/useJobs";
import { sessionKey } from "./session";
import "element-plus/dist/index.css";
import "./styles.css";

async function start() {
  const router = createAdminRouter();
  const session = shallowRef<Awaited<ReturnType<typeof getSession>> | null>(
    null,
  );
  const mount = document.querySelector<HTMLDivElement>("#app");
  if (!mount) return;
  router.beforeEach(async (to) => {
    if (to.meta.public) return true;
    try {
      session.value = await getSession();
      return true;
    } catch {
      clearJobs();
      return { name: "login", query: { expired: "1" } };
    }
  });
  router.afterEach((to) => {
    document.title = `${String(to.meta.title || "管理控制台")} · BossTodo`;
  });
  const app = createApp({
    setup() {
      provide(sessionKey, session);
      return () => h(RouterView);
    },
  });
  app.use(ElementPlus);
  app.use(router);
  app.mount(mount);
}

void start();
