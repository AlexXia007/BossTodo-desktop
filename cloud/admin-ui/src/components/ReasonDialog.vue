<script setup lang="ts">
import { shallowRef, watch } from "vue";
const open = defineModel<boolean>({ required: true });
const props = withDefaults(
  defineProps<{
    title: string;
    target?: string;
    description: string;
    pending?: boolean;
    requireReason?: boolean;
    confirmation?: string;
    confirmLabel?: string;
    danger?: boolean;
  }>(),
  { requireReason: true, confirmLabel: "确认操作" },
);
const emit = defineEmits<{ confirm: [reason: string] }>();
const reason = shallowRef("");
const typed = shallowRef("");
watch(open, () => {
  reason.value = "";
  typed.value = "";
});
</script>
<template>
  <el-dialog
    v-model="open"
    :title="title"
    :width="480"
    :close-on-click-modal="false"
    :close-on-press-escape="!pending"
    :show-close="!pending"
    :before-close="
      (done: () => void) => {
        if (!pending) done();
      }
    "
    destroy-on-close
  >
    <p v-if="target" class="dialog-target">{{ target }}</p>
    <p class="dialog-description">{{ description }}</p>
    <slot />
    <el-form
      label-position="top"
      @submit.prevent="emit('confirm', reason.trim())"
    >
      <el-form-item v-if="requireReason" label="操作原因" required
        ><el-input
          v-model="reason"
          type="textarea"
          :rows="3"
          maxlength="500"
          show-word-limit
          placeholder="填写本次操作的业务原因"
          :disabled="pending"
      /></el-form-item>
      <el-form-item
        v-if="confirmation"
        :label="`输入 ${confirmation} 确认`"
        required
        ><el-input v-model="typed" :disabled="pending" autocomplete="off"
      /></el-form-item>
    </el-form>
    <template #footer
      ><el-button :disabled="pending" @click="open = false">取消</el-button
      ><el-button
        :type="danger ? 'danger' : 'primary'"
        :loading="pending"
        :disabled="
          (requireReason && !reason.trim()) ||
          (!!confirmation && typed !== confirmation)
        "
        @click="emit('confirm', reason.trim())"
        >{{ confirmLabel }}</el-button
      ></template
    >
  </el-dialog>
</template>
