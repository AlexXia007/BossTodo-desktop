<script setup lang="ts">
import { ArrowUpRight, LockKeyhole, ShieldCheck } from "@lucide/vue";
import { RouterLink, useRoute } from "vue-router";
import { adminPath } from "../utils/paths";
const route = useRoute();
function login() {
  location.assign(adminPath("auth/login"));
}
</script>
<template>
  <main class="login-screen">
    <section class="login-panel">
      <div class="login-brand">
        <div class="brand-mark">M</div>
        <div><strong>BossTodo</strong><span>管理员控制台</span></div>
      </div>
      <div class="login-rule" />
      <div class="login-icon"><LockKeyhole :size="23" /></div>
      <h1>安全管理员登录</h1>
      <p class="login-copy">请使用组织统一身份提供方完成身份验证。</p>
      <el-alert
        v-if="route.query.expired"
        title="登录已过期，请重新验证身份。"
        type="warning"
        :closable="false"
        show-icon
        class="login-alert"
      /><el-button
        type="primary"
        size="large"
        class="login-button"
        @click="login"
        >使用统一身份登录<ArrowUpRight :size="17"
      /></el-button>
      <div class="login-foot">
        <ShieldCheck :size="15" />所有敏感操作均会记录审计日志
      </div>
      <RouterLink to="/" class="login-return">返回控制台首页</RouterLink>
    </section>
  </main>
</template>
