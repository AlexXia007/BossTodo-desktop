<template>
  <section class="receipt" role="status" aria-live="polite">
    <span class="icon"><Check :size="20" /></span>
    <div><strong>{{ receipt.title }}</strong><p v-if="receipt.detail">{{ receipt.detail }}</p></div>
  </section>
</template>
<script setup>
import { Check } from 'lucide-vue-next'
defineProps({ receipt: { type: Object, required: true } })
</script>
<style scoped>
.receipt { min-height: 112px; display: flex; gap: 13px; align-items: center; padding: 18px 0 24px; }
.icon { width: 40px; height: 40px; flex: none; display: grid; place-items: center; color: #24735b; background: #eaf5ef; border-radius: 50%; }
strong { display: block; color: #285e4c; font-size: 16px; line-height: 1.5; font-weight: 650; }
p { margin: 5px 0 0; color: #556478; font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; }
</style>
