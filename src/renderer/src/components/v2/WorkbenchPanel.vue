<template>
  <section class="workbench">
    <header class="panel-header">
      <div><h1>今日行动</h1><p>只看此刻需要您决定或推进的事情</p></div>
      <button class="refresh" title="刷新" @click="store.load()"><RefreshCw :size="16" /></button>
    </header>

    <div class="segments" role="tablist" aria-label="今日行动分类">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        :class="{ active: current === tab.id }"
        :aria-selected="current === tab.id"
        @click="current = tab.id"
      >
        <span>{{ tab.label }}</span><small v-if="groups[tab.id].length">{{ groups[tab.id].length }}</small>
      </button>
    </div>

    <div class="work-list">
      <article v-for="task in rows" :key="task.id" class="work-row" tabindex="0" @click="open(task.id)" @keydown.enter="open(task.id)">
        <span class="state-line" :data-type="task.workbenchType" />
        <div class="work-copy">
          <div class="title-line"><span class="action-tag" :data-type="task.workbenchType">{{ typeMeta(task).label }}</span><strong>{{ task.title }}</strong></div>
          <small v-if="task.workbenchType === 'delegated' && task.delegatedChildNames?.length">
            等待 {{ task.delegatedChildNames.length }} 位负责人交付
          </small>
          <small v-else-if="task.isRootEntry && task.activeChildCount">主事项 · {{ task.activeChildCount }} 项执行中</small>
          <small v-else-if="task.rootTitle !== task.title">属于：{{ task.rootTitle }}</small>
          <small v-else>{{ ownerLabel(task) }}</small>
        </div>
        <div class="next-action">
          <span>{{ momentLabel(task) }} · {{ momentTime(task) }}</span>
          <strong>{{ actionSummary(task) }}</strong>
        </div>
        <ChevronRight :size="17" class="arrow" />
      </article>

      <div v-if="!rows.length" class="empty">
        <CheckCircle2 :size="28" />
        <strong>{{ currentTab.emptyTitle }}</strong>
        <span>{{ currentTab.empty }}</span>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { CheckCircle2, ChevronRight, RefreshCw } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { groupWorkbench, workbenchTypeMeta } from '@/utils/workbench-presenter'

const store = useBossStore()
const current = ref('now')
const tabs = [
  { id: 'now', label: '现在要做', emptyTitle: '现在没有要您出手的事', empty: '秘书会把需要处理、跟进和确认的事项放到这里。' },
  { id: 'waiting', label: '等别人结果', emptyTitle: '目前没有等待中的委派', empty: '交给别人推进的事项会集中在这里。' },
  { id: 'upcoming', label: '事项临近', emptyTitle: '当前没有临近事项', empty: '接近事项时间的任务会出现在这里。' },
  { id: 'overdue', label: '已超时', emptyTitle: '当前没有超时事项', empty: '超过事项时间但尚未完成的任务会出现在这里。' },
  { id: 'risk', label: '有风险', emptyTitle: '当前没有风险事项', empty: '需要特别关注的事项会出现在这里。' }
]
const groups = computed(() => groupWorkbench(store.workbench))
const rows = computed(() => groups.value[current.value] || [])
const currentTab = computed(() => tabs.find((tab) => tab.id === current.value) || tabs[0])

function open(id) {
  store.selectTask(id)
}

function formatTime(value) {
  if (!value) return '未安排'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(value))
}

function typeMeta(task) {
  return workbenchTypeMeta(task.workbenchType)
}

function momentLabel(task) {
  if (['risk', 'upcoming', 'overdue'].includes(task.workbenchType)) return task.nextReminderAt ? '下一次提醒' : '事项时间'
  return task.nextReminderAt ? '下一次提醒' : typeMeta(task).timeLabel
}

function momentTime(task) {
  return formatTime(task.nextReminderAt || task.dueAt)
}

function actionSummary(task) {
  if (['risk', 'upcoming', 'overdue'].includes(task.workbenchType)) return task.riskReason || '需要判断下一步'
  if (task.workbenchType === 'delegated' && task.delegatedChildNames?.length) {
    return `${task.delegatedChildNames.join('、')}正在推进`
  }
  return task.nextAction || task.expectedResult || '等待明确下一步'
}

function ownerLabel(task) {
  if (task.isRootEntry && task.activeChildCount && task.ownerType === 'boss') return '您盯最终结果'
  if (task.ownerType === 'boss') return '您负责'
  if (task.ownerType === 'unassigned') return '待安排负责人'
  return task.ownerName || '已委派'
}
</script>

<style scoped>
.workbench { height: 100%; display: flex; flex-direction: column; background: #fff; }
.panel-header { height: 82px; padding: 17px 24px; border-bottom: 1px solid #e4e7eb; display: flex; align-items: center; justify-content: space-between; }
.panel-header h1 { margin: 0; font-size: 20px; color: #252b34; }
.panel-header p { margin: 5px 0 0; font-size: 12px; color: #8a929d; }
.refresh { width: 32px; height: 32px; border: 0; border-radius: 5px; background: #f0f2f5; color: #667181; display: grid; place-items: center; }
.segments { height: 48px; padding: 8px 24px 0; display: flex; gap: 24px; border-bottom: 1px solid #e4e7eb; }
.segments button { height: 40px; padding: 0; border: 0; border-bottom: 2px solid transparent; background: transparent; color: #6d7581; display: inline-flex; gap: 7px; align-items: center; font-size: 13px; }
.segments button.active { color: #285fc8; border-bottom-color: #376fe8; }
.segments small { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #edf0f4; display: grid; place-items: center; color: #697383; font-size: 10px; }
.work-list { flex: 1; overflow-y: auto; }
.work-row { width: 100%; min-height: 84px; border: 0; border-bottom: 1px solid #edf0f3; background: #fff; display: grid; grid-template-columns: 3px minmax(240px, 1.45fr) minmax(180px, .85fr) 18px; gap: 15px; align-items: center; padding: 10px 18px 10px 0; text-align: left; cursor: default; }
.work-row:hover { background: #f8f9fb; }
.work-row:focus-visible { outline: 2px solid #6b93e8; outline-offset: -2px; }
.state-line { align-self: stretch; background: #376fe8; }
.state-line[data-type='followup'] { background: #9b743c; }
.state-line[data-type='review'] { background: #347963; }
.state-line[data-type='delegated'] { background: #6f7f89; }
.state-line[data-type='risk'] { background: #bb4d48; }
.state-line[data-type='upcoming'] { background: #d18a32; }
.state-line[data-type='overdue'] { background: #bb4d48; }
.work-copy, .next-action { min-width: 0; display: grid; gap: 5px; }
.title-line { min-width: 0; display: flex; align-items: flex-start; gap: 8px; }
.title-line strong { min-width: 0; color: #303640; font-size: 14px; line-height: 1.35; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.action-tag { flex: none; min-width: 44px; height: 21px; padding: 0 6px; border-radius: 3px; display: inline-grid; place-items: center; color: #2f66d6; background: #edf3ff; font-size: 10px; }
.action-tag[data-type='followup'] { color: #805c27; background: #f8f1e5; }
.action-tag[data-type='review'] { color: #286d57; background: #e9f4ef; }
.action-tag[data-type='delegated'] { color: #53646f; background: #edf1f3; }
.action-tag[data-type='risk'] { color: #a33f3b; background: #fff0ef; }
.action-tag[data-type='upcoming'] { color: #9a641f; background: #fff5e7; }
.action-tag[data-type='overdue'] { color: #a33f3b; background: #fff0ef; }
.work-copy small { color: #8a929d; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.next-action span { color: #9098a3; font-size: 10px; }
.next-action strong { color: #4e5967; font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arrow { color: #a1a8b1; }
.empty { height: 320px; display: grid; place-content: center; justify-items: center; gap: 8px; color: #9aa1ac; }
.empty strong { color: #626b78; font-size: 14px; }
.empty span { max-width: 300px; text-align: center; font-size: 12px; }
</style>
