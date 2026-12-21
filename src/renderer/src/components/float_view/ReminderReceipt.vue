<template>
  <section class="receipt" role="status">
    <span class="icon"><Check :size="18" /></span>
    <div><strong>秘书已记下</strong><p>{{ text }}</p></div>
  </section>
</template>

<script setup>
import { Check } from 'lucide-vue-next'
defineProps({ text: { type: String, required: true } })
</script>

<style scoped>
.receipt { min-height: 180px; display: grid; grid-template-columns: 38px 1fr; gap: 13px; align-content: center; padding: 24px 8px; }
.icon { width: 38px; height: 38px; display: grid; place-items: center; color: #dffff3; background: #26795f; border-radius: 50%; }
strong { display: block; color: #285e4c; font-size: 15px; }
p { margin: 8px 0 0; color: #465c53; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
</style>
