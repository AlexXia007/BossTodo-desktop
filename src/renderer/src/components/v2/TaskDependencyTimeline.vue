<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronRight, ExternalLink, Plus, Search, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { dependsTransitively, taskMap } from '@/utils/task-dependencies'
import QuickTaskEntry from './QuickTaskEntry.vue'

const props = defineProps({
  current: { type: Object, required: true },
  predecessors: { type: Array, default: () => [] },
  successors: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
  readonly: { type: Boolean, default: false }
})
const emit = defineEmits(['link', 'unlink', 'create', 'open'])
const store = useBossStore()
const pickerSide = ref('')
const pickerTab = ref('existing')
const query = ref('')
const peekedId = ref('')
const pickerEl = ref(null)
const taskById = computed(() => taskMap(store.tasks))
const linkedIds = computed(() => new Set([
  ...props.predecessors.map((item) => item.id),
  ...props.successors.map((item) => item.id)
]))
const candidates = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase('zh-CN')
  return store.tasks
    .filter((task) => task.id !== props.current.id && !task.isDeleted && !task.isAbandoned && task.status !== 'done')
    .filter((task) => !linkedIds.value.has(task.id))
    .filter((task) => pickerSide.value === 'before'
      ? !dependsTransitively(taskById.value, task.id, props.current.id)
      : !dependsTransitively(taskById.value, props.current.id, task.id))
    .filter((task) => !needle || String(task.title || '').toLocaleLowerCase('zh-CN').includes(needle))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'zh-CN'))
})
const pickerTitle = computed(() => pickerSide.value === 'before' ? '添加前置事项' : '添加后置事项')

watch(pickerSide, async (side) => {
  query.value = ''
  pickerTab.value = 'existing'
  if (!side) return
  await nextTick()
  pickerEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
})

function togglePicker(side) {
  pickerSide.value = pickerSide.value === side ? '' : side
  peekedId.value = ''
}

function togglePeek(item) {
  peekedId.value = peekedId.value === item.id ? '' : item.id
}

function pickExisting(taskId) {
  emit('link', pickerSide.value, taskId)
}

function createNew(payload, done) {
  emit('create', pickerSide.value, payload, done)
}

function unlink(side, taskId) {
  peekedId.value = ''
  emit('unlink', side, taskId)
}

function statusLabel(item) {
  return { todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成' }[item.status] || '待办中'
}

function scheduleLabel(item) {
  if (!item.dueAt && !item.startAt) return '未安排时间'
  const date = new Date(item.startAt || item.dueAt)
  if (Number.isNaN(date.getTime())) return '未安排时间'
  const today = new Date()
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const delta = Math.round((target.getTime() - dayStart.getTime()) / 86400000)
  const relative = { '-1': '昨天', 0: '今天', 1: '明天', 2: '后天' }[delta]
  const day = relative || new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short' }).format(date)
  if (item.scheduleMode === 'date') return day
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
  if (item.scheduleMode === 'range' && item.endAt) {
    const end = new Date(item.endAt)
    const sameDay = end.toDateString() === date.toDateString()
    return `${day} ${clock}-${sameDay ? '' : `${new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(end)} `}${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(end)}`
  }
  return `${day} ${clock}`
}

function ownerLabel(item) {
  if (item.ownerType !== 'contact') return '我负责'
  return store.contacts.find((contact) => contact.id === item.ownerContactId)?.name || '联系人'
}

function listLabel(item) {
  return store.lists.find((list) => list.id === item.listId)?.name || '收集箱'
}
</script>

<template>
  <div class="dep-timeline" :class="{ 'has-picker': pickerSide }">
    <button v-if="!readonly" type="button" class="dep-add before" :class="{ active: pickerSide === 'before' }" @click="togglePicker('before')">
      <Plus :size="14" />添加前置
    </button>

    <div class="dep-list" aria-label="前后事项时间轴">
      <div v-for="item in predecessors" :key="item.id" class="dep-item side-before" :data-status="item.status">
        <button type="button" class="dep-row" :aria-expanded="peekedId === item.id" @click="togglePeek(item)">
          <span class="dep-dot" />
          <span class="dep-copy">
            <strong>{{ item.title }}</strong>
            <small>{{ statusLabel(item) }} · {{ scheduleLabel(item) }}</small>
          </span>
          <ChevronRight :size="14" class="dep-chevron" />
        </button>
        <transition name="dep-peek">
          <div v-if="peekedId === item.id" class="dep-peek">
            <dl>
              <div><dt>状态</dt><dd>{{ statusLabel(item) }}</dd></div>
              <div><dt>时间</dt><dd>{{ scheduleLabel(item) }}</dd></div>
              <div><dt>负责人</dt><dd>{{ ownerLabel(item) }}</dd></div>
              <div><dt>分组</dt><dd>{{ listLabel(item) }}</dd></div>
            </dl>
            <div v-if="!readonly" class="dep-peek-actions">
              <button type="button" @click="emit('open', item.id)"><ExternalLink :size="13" />打开</button>
              <button type="button" class="quiet" @click="unlink('before', item.id)">移除前置</button>
            </div>
          </div>
        </transition>
      </div>

      <div class="dep-item side-current">
        <span class="dep-dot current" />
        <span class="dep-copy">
          <strong>{{ current.title }}</strong>
          <small>当前事项</small>
        </span>
      </div>

      <div v-for="item in successors" :key="item.id" class="dep-item side-after" :data-status="item.status">
        <button type="button" class="dep-row" :aria-expanded="peekedId === item.id" @click="togglePeek(item)">
          <span class="dep-dot" />
          <span class="dep-copy">
            <strong>{{ item.title }}</strong>
            <small>{{ statusLabel(item) }} · {{ scheduleLabel(item) }}</small>
          </span>
          <ChevronRight :size="14" class="dep-chevron" />
        </button>
        <transition name="dep-peek">
          <div v-if="peekedId === item.id" class="dep-peek">
            <dl>
              <div><dt>状态</dt><dd>{{ statusLabel(item) }}</dd></div>
              <div><dt>时间</dt><dd>{{ scheduleLabel(item) }}</dd></div>
              <div><dt>负责人</dt><dd>{{ ownerLabel(item) }}</dd></div>
              <div><dt>分组</dt><dd>{{ listLabel(item) }}</dd></div>
            </dl>
            <div v-if="!readonly" class="dep-peek-actions">
              <button type="button" @click="emit('open', item.id)"><ExternalLink :size="13" />打开</button>
              <button type="button" class="quiet" @click="unlink('after', item.id)">移除后置</button>
            </div>
          </div>
        </transition>
      </div>
    </div>

    <button v-if="!readonly" type="button" class="dep-add after" :class="{ active: pickerSide === 'after' }" @click="togglePicker('after')">
      <Plus :size="14" />添加后置
    </button>

    <div v-if="pickerSide" ref="pickerEl" class="dep-picker" :class="pickerSide">
      <div class="dep-picker-head">
        <strong>{{ pickerTitle }}</strong>
        <button type="button" aria-label="关闭" @click="pickerSide = ''"><X :size="14" /></button>
      </div>
      <div class="dep-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="pickerTab === 'existing'" :class="{ active: pickerTab === 'existing' }" @click="pickerTab = 'existing'">搜索现有</button>
        <button type="button" role="tab" :aria-selected="pickerTab === 'new'" :class="{ active: pickerTab === 'new' }" @click="pickerTab = 'new'">新建</button>
      </div>
      <template v-if="pickerTab === 'existing'">
        <label class="dep-search"><Search :size="14" /><input v-model="query" placeholder="搜索事项名称" aria-label="搜索事项" /></label>
        <div class="dep-candidates">
          <button v-for="item in candidates" :key="item.id" type="button" :disabled="busy" @click="pickExisting(item.id)">
            <span class="candidate-copy"><strong>{{ item.title }}</strong><small>{{ statusLabel(item) }} · {{ listLabel(item) }}</small></span>
            <Plus :size="14" />
          </button>
          <p v-if="!candidates.length" class="dep-empty">{{ query ? '没有匹配的事项' : '没有可关联的事项' }}</p>
        </div>
      </template>
      <QuickTaskEntry v-else :placeholder="pickerSide === 'before' ? '前置事项标题，可写时间' : '后置事项标题，可写时间'" :submit-label="pickerSide === 'before' ? '添加前置' : '添加后置'" @submit="createNew" />
    </div>
  </div>
</template>

<style scoped>
.dep-timeline { display: grid; gap: 6px; }
.dep-add.before { order: 1; }
.dep-list { order: 2; }
.dep-add.after { order: 3; }
.dep-picker.before { order: 0; }
.dep-picker.after { order: 4; }
.dep-add { justify-self: stretch; min-height: 30px; padding: 0 10px; border: 1px dashed #c9d4e4; border-radius: 6px; background: #fafbfd; color: #5e7bae; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font: inherit; font-size: 12px; cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
.dep-add:hover, .dep-add.active { border-color: #9eb7e8; background: #eef4ff; color: #245fce; }
.dep-list { position: relative; display: grid; gap: 4px; padding: 4px 0; }
.dep-list::before { content: ''; position: absolute; left: 15px; top: 10px; bottom: 10px; width: 2px; border-radius: 2px; background: linear-gradient(180deg, #376fe8 0%, #9db7ee 48%, #376fe8 52%, #c8d7f3 100%); background-size: 100% 200%; animation: dep-flow 2.8s linear infinite; }
@keyframes dep-flow { from { background-position: 0 0; } to { background-position: 0 -200%; } }
.dep-item { position: relative; display: grid; gap: 4px; animation: dep-enter 220ms ease both; }
@keyframes dep-enter { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.dep-row { width: 100%; min-height: 40px; padding: 6px 8px 6px 36px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; display: grid; grid-template-columns: minmax(0, 1fr) 14px; align-items: center; gap: 6px; text-align: left; cursor: pointer; transition: background 140ms ease, border-color 140ms ease; }
.dep-row:hover, .dep-row[aria-expanded='true'] { border-color: #d9e2f2; background: #f6f9ff; }
.dep-dot { position: absolute; left: 11px; top: 14px; width: 10px; height: 10px; border-radius: 50%; background: #fff; border: 2px solid #6d8fd2; box-shadow: 0 0 0 3px #fff; }
.dep-dot.current { top: 16px; left: 9px; width: 14px; height: 14px; border-color: #376fe8; background: #376fe8; box-shadow: 0 0 0 3px #fff, 0 0 0 6px #dbe6fb; }
.dep-item[data-status='done'] .dep-dot { border-color: #8fb9aa; background: #8fb9aa; }
.dep-copy { min-width: 0; display: grid; gap: 2px; }
.dep-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; color: #3f4c61; }
.dep-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: #8a929f; }
.side-current .dep-copy strong { font-weight: 650; color: #245fce; }
.side-current .dep-copy small { color: #6d8fd2; }
.side-current { min-height: 40px; display: grid; align-items: center; }
.side-current .dep-copy { padding: 6px 8px 6px 36px; }
.dep-chevron { color: #a0a8b3; transition: transform 140ms ease; }
.dep-row[aria-expanded='true'] .dep-chevron { transform: rotate(90deg); }
.dep-peek { margin: 0 0 2px 36px; padding: 8px 10px; border: 1px solid #e1e7f1; border-radius: 6px; background: #fbfcfe; display: grid; gap: 8px; }
.dep-peek dl { margin: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; }
.dep-peek dl div { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 4px; font-size: 11px; }
.dep-peek dt { color: #9aa1ac; }
.dep-peek dd { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #4a5360; }
.dep-peek-actions { display: flex; gap: 6px; }
.dep-peek-actions button { min-height: 26px; padding: 0 8px; border: 1px solid #cfdcf1; border-radius: 5px; background: #fff; color: #3b64b4; display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: 11px; cursor: pointer; }
.dep-peek-actions button:hover { background: #eef4ff; }
.dep-peek-actions button.quiet { border-color: transparent; background: transparent; color: #8a929d; }
.dep-peek-actions button.quiet:hover { color: #b34b48; background: #fff1f0; }
.dep-peek-enter-active, .dep-peek-leave-active { transition: opacity 160ms ease, transform 160ms ease; }
.dep-peek-enter-from, .dep-peek-leave-to { opacity: 0; transform: translateY(-3px); }
.dep-picker { padding: 8px; border: 1px solid #dfe4eb; border-radius: 6px; background: #fff; display: grid; gap: 7px; animation: dep-enter 220ms ease both; }
.dep-picker-head { display: flex; align-items: center; justify-content: space-between; }
.dep-picker-head strong { font-size: 12px; font-weight: 600; color: #4a5360; }
.dep-picker-head button { width: 24px; height: 24px; border: 0; border-radius: 5px; background: transparent; color: #788594; display: grid; place-items: center; cursor: pointer; }
.dep-tabs { display: flex; gap: 2px; padding: 2px; border-radius: 6px; background: #f0f2f5; }
.dep-tabs button { flex: 1; height: 26px; border: 0; border-radius: 4px; background: transparent; color: #7a8491; font: inherit; font-size: 11px; cursor: pointer; }
.dep-tabs button.active { background: #fff; color: #245fce; font-weight: 600; box-shadow: 0 1px 3px rgba(42,57,78,.12); }
.dep-search { height: 32px; padding: 0 8px; border: 1px solid #dfe3e8; border-radius: 5px; display: grid; grid-template-columns: 16px 1fr; align-items: center; gap: 6px; color: #8a929d; }
.dep-search input { min-width: 0; border: 0; outline: 0; background: transparent; color: #303640; font: inherit; font-size: 12px; user-select: text; }
.dep-candidates { max-height: 168px; overflow-y: auto; display: grid; gap: 3px; }
.dep-candidates button { width: 100%; min-height: 36px; padding: 5px 7px; border: 1px solid #edf0f3; border-radius: 5px; background: #fafbfc; color: #4a5360; display: grid; grid-template-columns: minmax(0, 1fr) 14px; align-items: center; gap: 6px; text-align: left; cursor: pointer; }
.dep-candidates button:hover { border-color: #a7bce6; background: #f4f7fd; }
.candidate-copy { min-width: 0; display: grid; gap: 1px; }
.candidate-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; }
.candidate-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: #8b939e; }
.dep-empty { margin: 0; padding: 12px 0; color: #999fa8; font-size: 11px; text-align: center; }
@media (prefers-reduced-motion: reduce) { .dep-list::before { animation: none; } .dep-item, .dep-picker { animation: none; } }
</style>
