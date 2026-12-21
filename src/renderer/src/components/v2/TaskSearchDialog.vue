<template>
  <Teleport to="body">
    <div class="search-backdrop" @mousedown.self="emit('close')" @keydown.esc.stop.prevent="emit('close')">
      <section class="search-dialog" role="dialog" aria-modal="true" aria-label="搜索任务">
        <label class="search-input-row">
          <Search :size="19" />
          <input ref="input" v-model="query" type="search" placeholder="搜索任务标题、描述或落实结果" aria-label="搜索任务" @keydown.enter.prevent="openFirst" />
          <button type="button" title="关闭搜索" aria-label="关闭搜索" @click="emit('close')"><X :size="17" /></button>
        </label>
        <div class="search-results" role="listbox" aria-label="搜索结果">
          <button
            v-for="task in results"
            :key="task.id"
            type="button"
            role="option"
            :aria-selected="false"
            :data-task-id="task.id"
            @click="emit('select', task.id)"
          >
            <span class="result-icon"><Check v-if="task.status === 'done'" :size="15" /><ListTodo v-else :size="15" /></span>
            <span class="result-copy">
              <strong>{{ task.title }}</strong>
              <small v-if="detailPreviewText(task.detail, 90)">{{ detailPreviewText(task.detail, 90) }}</small>
              <small v-else-if="task.expectedResult">{{ task.expectedResult }}</small>
            </span>
            <span class="result-meta">
              <small>{{ listName(task.listId) }}</small>
              <small>{{ statusName(task) }}</small>
            </span>
          </button>
          <div v-if="!query.trim()" class="search-empty">输入关键词搜索任务</div>
          <div v-else-if="!results.length" class="search-empty">没有匹配的任务</div>
          <div v-else-if="results.length === limit" class="search-count">显示前 {{ limit }} 项</div>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { Check, ListTodo, Search, X } from 'lucide-vue-next'
import { detailPlainText, detailPreviewText } from '@/utils/detail-rich-text'

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  lists: { type: Array, default: () => [] }
})
const emit = defineEmits(['close', 'select'])
const input = ref(null)
const query = ref('')
const limit = 50

const results = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  if (!term) return []
  return props.tasks
    .map((task) => {
      const title = String(task.title || '').toLocaleLowerCase()
      const searchable = [task.title, detailPlainText(task.detail), task.expectedResult, task.ownerName]
        .filter(Boolean).join('\n').toLocaleLowerCase()
      if (!searchable.includes(term)) return null
      return { task, rank: title.startsWith(term) ? 0 : title.includes(term) ? 1 : 2 }
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank || String(b.task.updatedAt || '').localeCompare(String(a.task.updatedAt || '')))
    .slice(0, limit)
    .map(({ task }) => task)
})

function listName(id) {
  return props.lists.find((list) => list.id === id)?.name || '我的清单'
}

function statusName(task) {
  if (task.isDeleted) return '垃圾箱'
  if (task.isAbandoned) return '已放弃'
  return ({ todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待确认', done: '已完成' })[task.status] || ''
}

function openFirst() {
  if (results.value[0]) emit('select', results.value[0].id)
}

onMounted(() => nextTick(() => input.value?.focus()))
</script>

<style scoped>
.search-backdrop { position: fixed; z-index: 1200; inset: 0; display: flex; justify-content: center; align-items: flex-start; padding: min(16vh, 110px) 20px 20px; background: rgba(28, 35, 46, .34); }
.search-dialog { width: min(620px, 100%); max-height: min(70vh, 620px); display: flex; flex-direction: column; overflow: hidden; border: 1px solid #dce2e9; border-radius: 8px; background: #fff; box-shadow: 0 20px 55px rgba(21, 31, 45, .25); }
.search-input-row { min-height: 56px; padding: 0 15px; display: flex; align-items: center; gap: 11px; border-bottom: 1px solid #e6e9ed; color: #7e8998; }
.search-input-row input { flex: 1; min-width: 0; height: 42px; border: 0; outline: 0; background: transparent; color: #2f3742; font-size: 15px; }
.search-input-row input::placeholder { color: #9aa2ad; }
.search-input-row button { width: 30px; height: 30px; border: 0; border-radius: 4px; display: grid; place-items: center; background: transparent; color: #8993a0; cursor: pointer; }
.search-input-row button:hover { background: #f0f2f5; color: #475365; }
.search-results { min-height: 110px; overflow-y: auto; padding: 6px; }
.search-results > button { width: 100%; min-height: 56px; padding: 8px 10px; border: 0; border-radius: 5px; background: transparent; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; gap: 9px; color: #414b59; text-align: left; cursor: pointer; }
.search-results > button:hover, .search-results > button:focus-visible { outline: 0; background: #f1f5fb; }
.result-icon { color: #8290a2; display: grid; place-items: center; }
.result-copy { min-width: 0; display: grid; gap: 3px; }
.result-copy strong { overflow: hidden; color: #303844; font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.result-copy small, .result-meta small { overflow: hidden; color: #8993a0; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.result-meta { max-width: 132px; display: grid; justify-items: end; gap: 3px; }
.search-empty { padding: 34px 12px; color: #929ba7; font-size: 12px; text-align: center; }
.search-count { padding: 8px 11px 6px; color: #9aa2ad; font-size: 10px; text-align: center; }
</style>
