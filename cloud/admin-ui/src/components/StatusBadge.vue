<script setup lang="ts">
import { computed } from "vue";
const props = defineProps<{ value: unknown }>();
const labels: Record<string, string> = {
  active: "正常",
  disabled: "已禁用",
  online: "在线",
  offline: "离线",
  revoked: "已撤销",
  pending: "待处理",
  queued: "排队中",
  running: "执行中",
  sending: "发送中",
  sent: "已发送",
  delivered: "已送达",
  acknowledged: "已确认",
  failed: "失败",
  dead: "失败",
  dead_letter: "死信",
  succeeded: "已完成",
  success: "成功",
  completed: "已完成",
  published: "已发布",
  draft: "草稿",
  withdrawn: "已撤回",
  uploading: "上传中",
  ready: "就绪",
  cancelled: "已取消",
  canceled: "已取消",
  resolved: "已解决",
  unresolved: "未解决",
  delivery_unknown: "送达未知",
  unknown: "未知",
  healthy: "正常",
  degraded: "异常",
  verified: "已校验",
  email_unverified: "待验证邮箱",
  first_login_pending: "未完成首次登录",
  restored: "恢复验证通过",
};
const status = computed(() => String(props.value || "unknown"));
const label = computed(() => labels[status.value] || status.value);
const tone = computed(() =>
  [
    "active",
    "online",
    "succeeded",
    "success",
    "completed",
    "published",
    "delivered",
    "acknowledged",
    "healthy",
    "verified",
  ].includes(status.value)
    ? "success"
    : ["failed", "dead", "dead_letter", "disabled", "degraded"].includes(
          status.value,
        )
      ? "danger"
      : [
            "pending",
            "queued",
            "running",
            "sending",
            "unresolved",
            "delivery_unknown",
            "email_unverified",
            "first_login_pending",
          ].includes(status.value)
        ? "warning"
        : "info",
);
</script>
<template>
  <el-tag :type="tone" effect="light" size="small" class="status-badge"
    ><span class="status-dot" />{{ label }}</el-tag
  >
</template>
