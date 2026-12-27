import { defineConfig, loadEnv } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const configured =
    process.env.PUBLIC_BASE_PATH || env.PUBLIC_BASE_PATH || "/bosstodo/admin/";
  const base = `/${configured.replace(/^\/+|\/+$/g, "")}/`.replace(
    /^\/\/$/,
    "/",
  );
  const proxyTarget = process.env.ADMIN_API_PROXY || env.ADMIN_API_PROXY;
  return {
    base,
    plugins: [vue()],
    server: {
      port: 5178,
      strictPort: true,
      proxy: proxyTarget
        ? {
            [`${base}api`]: {
              target: proxyTarget,
              changeOrigin: true,
              rewrite: path => path.replace(base, "/admin/"),
            },
            [`${base}auth`]: {
              target: proxyTarget,
              changeOrigin: true,
              rewrite: path => path.replace(base, "/admin/"),
            },
          }
        : undefined,
    },
  };
});
