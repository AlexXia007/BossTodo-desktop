<script setup>
defineProps({
  icon: { type: [Object, Function], required: true },
  label: { type: String, required: true }
})
</script>

<template>
  <section class="detail-field">
    <span class="detail-field-icon" role="img" tabindex="0" :aria-label="label" :data-tooltip="label">
      <component :is="icon" :size="18" :stroke-width="1.6" />
    </span>
    <div class="detail-field-content"><slot /></div>
  </section>
</template>

<style scoped>
.detail-field { display: grid; grid-template-columns: 20px minmax(0, 1fr); align-items: start; gap: 12px; padding: 12px 0; }
.detail-field-icon { position: relative; display: grid; place-items: center; width: 20px; height: 32px; color: #929ba7; border-radius: 3px; }
.detail-field-icon:focus-visible { outline: 2px solid #91afe5; outline-offset: 2px; }
.detail-field-icon::after { content: attr(data-tooltip); position: absolute; z-index: 3; top: 34px; left: -2px; width: max-content; max-width: 160px; padding: 5px 8px; border-radius: 4px; background: #303640; color: #fff; font-size: 12px; line-height: 1.5; font-weight: 400; pointer-events: none; opacity: 0; visibility: hidden; transition: opacity 100ms ease; }
.detail-field-icon:hover::after, .detail-field-icon:focus-visible::after { opacity: 1; visibility: visible; }
.detail-field-content { min-width: 0; }
</style>
