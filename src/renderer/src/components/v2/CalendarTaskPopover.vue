<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GripHorizontal, X } from 'lucide-vue-next'

const props = defineProps({
  title: { type: String, required: true },
  count: { type: Number, required: true },
  anchor: { type: Object, required: true },
  movable: Boolean
})
const emit = defineEmits(['close'])
const panel = ref(null)
const position = ref({ x: 0, y: 0 })
let detached = false
let grip = null
let observer

function place(x, y) {
  const el = panel.value
  const bounds = el.offsetParent.getBoundingClientRect()
  const clamp = (value, limit) => Math.max(4, Math.min(value, limit - 4))
  position.value = { x: clamp(x, bounds.width - el.offsetWidth), y: clamp(y, bounds.height - el.offsetHeight) }
}

function align() {
  if (!panel.value) return
  if (detached) return place(position.value.x, position.value.y)
  const anchor = props.anchor.getBoundingClientRect()
  const bounds = panel.value.offsetParent.getBoundingClientRect()
  const below = anchor.bottom - bounds.top + 4
  const above = anchor.top - bounds.top - panel.value.offsetHeight - 4
  place(anchor.right - bounds.left - panel.value.offsetWidth,
    below + panel.value.offsetHeight > bounds.height && above >= 4 ? above : below)
}

function grab(event) {
  if (!props.movable || !event.isPrimary || event.button !== 0) return
  grip = { id: event.pointerId, dx: event.clientX - position.value.x, dy: event.clientY - position.value.y }
  event.currentTarget.setPointerCapture(event.pointerId)
}
function move(event) {
  if (grip?.id !== event.pointerId) return
  detached = true
  place(event.clientX - grip.dx, event.clientY - grip.dy)
}
function close(restoreFocus) {
  emit('close')
  if (restoreFocus && props.anchor.isConnected) props.anchor.focus({ preventScroll: true })
}
function outside(event) {
  if (!props.movable && !panel.value.contains(event.target) && !props.anchor.contains(event.target)) close(false)
}
function escape(event) {
  if (event.key === 'Escape' && !event.defaultPrevented) close(true)
}
onMounted(() => {
  align()
  panel.value.focus({ preventScroll: true })
  observer = new ResizeObserver(align)
  observer.observe(panel.value)
  observer.observe(panel.value.offsetParent)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', escape)
})
watch(() => props.anchor, () => nextTick(align))
onBeforeUnmount(() => {
  observer?.disconnect()
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', escape)
})
</script>

<template>
  <section ref="panel" class="calendar-task-popover" role="dialog" :aria-label="title" tabindex="-1"
    :style="{ left: `${position.x}px`, top: `${position.y}px` }">
    <header>
      <div class="popover-heading" :class="{ movable }" :title="movable ? '拖动面板' : undefined"
        @pointerdown="grab" @pointermove="move" @lostpointercapture="grip = null">
        <GripHorizontal v-if="movable" :size="15" /><strong>{{ title }}</strong><small>{{ count }} 项</small>
      </div>
      <button type="button" :aria-label="`关闭${title}`" title="关闭" @click="close(true)"><X :size="16" /></button>
    </header>
    <div class="popover-list"><slot /></div>
  </section>
</template>

<style scoped>
.calendar-task-popover { position: absolute; z-index: 18; box-sizing: border-box; width: min(252px, calc(100% - 8px)); max-height: min(340px, calc(100% - 12px)); display: flex; flex-direction: column; background: #fff; border: 1px solid #cdd8e5; border-radius: 6px; box-shadow: 0 6px 24px #20365426; outline: 0; -webkit-app-region: no-drag; }
header { display: flex; align-items: center; gap: 4px; min-height: 35px; padding: 0 5px 0 10px; border-bottom: 1px solid #e7ebef; }
.popover-heading { flex: 1; align-self: stretch; display: flex; align-items: center; gap: 7px; color: #334256; font-size: 12px; }
.popover-heading small, .popover-heading svg { color: #788698; }
.movable { cursor: grab; touch-action: none; user-select: none; }
.movable:active { cursor: grabbing; }
header button { display: grid; place-items: center; width: 26px; height: 26px; padding: 0; background: transparent; border: 0; border-radius: 4px; color: #627185; cursor: pointer; }
header button:hover { background: #edf2f8; }
.popover-list { overflow: auto; overscroll-behavior: contain; padding: 4px; }
</style>
