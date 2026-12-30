<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { Check, ChevronDown, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'

const props = defineProps({ task: { type: Object, required: true } })
const emit = defineEmits(['close', 'submit'])
const store = useBossStore()
const titleInput = ref(null)
const title = ref('')
const date = ref(dayInput(0))
const time = ref('')
const ownerId = ref(props.task.ownerType === 'contact' && props.task.ownerContactId ? props.task.ownerContactId : 'boss')
const busy = ref(false)
const error = ref('')
const ownerOptions = computed(() => [
  { id: 'boss', label: '我负责' },
  ...store.contacts.map((contact) => ({ id: contact.id, label: contact.name }))
])
const datePresets = computed(() => [
  { label: '今天', value: dayInput(0) },
  { label: '明天', value: dayInput(1) },
  { label: '后天', value: dayInput(2) }
])

function dayInput(offset = 0) {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
}

function submit() {
  if (busy.value) return
  if (!title.value.trim()) { error.value = '请写一下后续事项的标题'; return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) { error.value = '请选择日期'; return }
  if (time.value && !/^\d{2}:\d{2}$/.test(time.value)) { error.value = '时间格式应为 09:30'; return }
  error.value = ''
  busy.value = true
  emit('submit', { title: title.value.trim(), date: date.value, time: time.value, ownerId: ownerId.value }, (failure) => {
    busy.value = false
    if (failure) error.value = failure.message || '添加后续事项失败'
  })
}

onMounted(async () => {
  await nextTick()
  titleInput.value?.focus({ preventScroll: true })
})
</script>

<template>
  <Teleport to="body">
    <div class="followup-backdrop" @mousedown.self="emit('close')">
      <section class="followup-dialog" role="dialog" aria-modal="true" aria-labelledby="followup-title" @keydown.esc.stop="emit('close')">
        <header class="followup-head">
          <div>
            <small>完成「{{ task.title }}」并继续</small>
            <h2 id="followup-title">添加后续事项</h2>
          </div>
          <button type="button" aria-label="关闭" @click="emit('close')"><X :size="16" /></button>
        </header>
        <label class="followup-field">
          <span>标题</span>
          <input ref="titleInput" v-model="title" placeholder="接下来要做什么" @keydown.enter.exact.prevent="submit" />
        </label>
        <div class="followup-field">
          <span>时间</span>
          <div class="date-presets">
            <button v-for="preset in datePresets" :key="preset.label" type="button" :class="{ active: date === preset.value }"
              @click="date = preset.value">{{ preset.label }}</button>
          </div>
          <div class="date-row">
            <input v-model="date" type="date" aria-label="日期" />
            <input v-model="time" type="time" aria-label="时间（可选）" />
          </div>
          <small>不填时间就按整天事项处理，默认放到今天。</small>
        </div>
        <label class="followup-field">
          <span>负责人</span>
          <span class="select-wrap">
            <select v-model="ownerId" aria-label="负责人">
              <option v-for="option in ownerOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
            </select>
            <ChevronDown :size="14" />
          </span>
          <small>默认沿用原事项的负责人和分组。</small>
        </label>
        <p v-if="error" class="followup-error" role="alert">{{ error }}</p>
        <footer class="followup-actions">
          <button type="button" class="cancel" :disabled="busy" @click="emit('close')">取消</button>
          <button type="button" class="confirm" :disabled="busy" @click="submit"><Check :size="15" />{{ busy ? '正在添加…' : '完成并添加' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.followup-backdrop { position: fixed; inset: 0; z-index: 300; background: rgba(24,32,44,.28); display: grid; place-items: center; }
.followup-dialog { width: min(420px, calc(100vw - 32px)); box-sizing: border-box; padding: 18px 20px 16px; border-radius: 10px; background: #fff; box-shadow: 0 24px 60px rgba(20,28,40,.24); color: #2b313a; display: grid; gap: 14px; }
.followup-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.followup-head small { display: block; max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8a929d; font-size: 11px; }
.followup-head h2 { margin: 4px 0 0; font-size: 17px; font-weight: 650; color: #252a32; }
.followup-head button { width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: #788594; display: grid; place-items: center; cursor: pointer; }
.followup-head button:hover { background: #f0f3f7; }
.followup-field { display: grid; gap: 6px; color: #727b88; font-size: 12px; }
.followup-field > span:first-child { font-size: 11px; color: #8a929d; }
.followup-field input, .followup-field select { width: 100%; min-width: 0; height: 34px; box-sizing: border-box; padding: 0 9px; border: 1px solid #dfe3e8; border-radius: 6px; background: #fff; color: #303640; font: inherit; font-size: 13px; }
.followup-field input:focus-visible, .followup-field select:focus-visible { outline: 2px solid #6b93e8; outline-offset: 1px; }
.date-presets { display: flex; gap: 6px; }
.date-presets button { height: 28px; padding: 0 12px; border: 1px solid #dfe3e8; border-radius: 999px; background: #fff; color: #5d6876; font: inherit; font-size: 12px; cursor: pointer; }
.date-presets button.active { border-color: #9eb7e8; background: #eef4ff; color: #245fce; font-weight: 600; }
.date-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.followup-field small { color: #9aa1ac; font-size: 11px; }
.select-wrap { position: relative; display: block; }
.select-wrap select { appearance: none; padding-right: 28px; }
.select-wrap svg { position: absolute; right: 9px; top: 10px; color: #8a929d; pointer-events: none; }
.followup-error { margin: 0; color: #b34b48; font-size: 12px; }
.followup-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 2px; }
.followup-actions button { min-height: 36px; padding: 0 14px; border-radius: 6px; font: inherit; font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.followup-actions .cancel { border: 1px solid #dfe3e8; background: #fff; color: #4b5563; }
.followup-actions .cancel:hover { background: #f4f6f8; }
.followup-actions .confirm { border: 0; background: #376fe8; color: #fff; font-weight: 600; }
.followup-actions .confirm:hover:not(:disabled) { background: #2f62cf; }
.followup-actions button:disabled { opacity: .55; }
</style>
