<script setup>
import { computed } from 'vue'

const props = defineProps({
  unit: { type: Object, required: true },
  level: { type: Number, default: 0 },
  unlocked: { type: Boolean, default: false },
  dragState: { type: Object, required: true }
})

const dropMode = computed(() => {
  if (props.dragState.kind === 'chain-item') return ''
  if (props.unlocked && props.dragState.kind === 'task') return ''
  return props.dragState.targetChainId === props.unit.id ? props.dragState.mode : ''
})
</script>

<template>
  <section
    class="task-chain-group"
    :class="{ unlocked, dragging: dragState.sourceChainId === unit.id }"
    :style="{ '--chain-indent': `${level * 22}px` }"
    :data-chain-id="unit.id"
    :data-level="level"
  >
    <div v-if="dropMode" class="group-drop-indicator" :class="dropMode" />
    <div class="chain-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.task-chain-group {
  position: relative;
  margin: 2px 0 5px;
  border: 0;
  border-radius: 0;
  background: transparent;
  overflow: visible;
  transition: opacity 140ms ease;
}
.task-chain-group.dragging { opacity: .48; }
.chain-body { position: relative; overflow: visible; }
.chain-body :deep(.task-row) { background: transparent; }
.group-drop-indicator { position: absolute; z-index: 8; left: calc(12px + var(--chain-indent)); right: 10px; height: 2px; background: #376fe8; pointer-events: none; }
.group-drop-indicator.before { top: -2px; }
.group-drop-indicator.after { bottom: -2px; }
</style>
