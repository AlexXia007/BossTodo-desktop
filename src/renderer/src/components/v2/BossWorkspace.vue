<template>
  <div class="workspace" :class="{ immersive: pomodoroImmersive }">
    <div v-if="!pomodoroImmersive" class="rail-wrap">
      <AppRail />
      <button
        v-if="sidebarCollapsed"
        class="pane-toggle sidebar-expand-button"
        type="button" title="展开事项导航栏" aria-label="展开事项导航栏"
        @pointerdown="beginResize('sidebar', $event, true)"
        @click="expandPane('sidebar')"
      ><ChevronRight :size="16" /></button>
    </div>
    <WorkspaceSidebar v-if="!pomodoroImmersive && !sidebarCollapsed" :style="{ width: `${sidebarWidth}px`, minWidth: `${sidebarWidth}px` }"
      :has-active-filters="hasActiveFilters" @clear-filters="clearFilters" />
    <div v-if="!pomodoroImmersive && !sidebarCollapsed" class="pane-resizer sidebar-resizer" title="调整清单栏宽度" @pointerdown="beginResize('sidebar', $event)">
      <button
        class="pane-toggle sidebar-collapse-button"
        type="button" title="收起事项导航栏" aria-label="收起事项导航栏"
        @click="collapseSidebar(sidebarWidth)"
      ><ChevronLeft :size="16" /></button>
    </div>
    <main class="main-area">
      <div v-if="store.section !== 'calendar'" class="window-drag" :class="{ 'task-window-drag': store.section === 'tasks' }" />
      <div class="window-controls">
        <button type="button" title="最小化" aria-label="最小化窗口" @click="api.windows.minimize('taskManager')"><Minus :size="15" /></button>
        <button type="button" title="最大化" aria-label="最大化窗口" @click="api.windows.maximize('taskManager')"><Square :size="13" /></button>
        <button type="button" class="close" title="关闭" aria-label="关闭窗口" @click="api.windows.close('taskManager')"><X :size="16" /></button>
      </div>

      <section v-if="store.section === 'tasks'" class="tasks-section" @click="clearSelectionOnBlank">
        <header class="task-header">
          <div><h1 :title="categoryTitle">{{ categoryTitle }}</h1><p>{{ taskSummary }}</p></div>
          <div class="task-header-actions">
            <div class="view-switch" role="group" aria-label="视图切换">
              <button type="button" :class="{ active: viewMode === 'tasks' }" title="任务" aria-label="任务" :aria-pressed="viewMode === 'tasks'" @click="viewMode = 'tasks'"><List :size="15" /><span>任务</span></button>
              <button type="button" :class="{ active: viewMode === 'table' }" title="列表" aria-label="列表" :aria-pressed="viewMode === 'table'" @click="viewMode = 'table'"><Table2 :size="15" /><span>列表</span></button>
              <button type="button" :class="{ active: viewMode === 'gantt' }" title="甘特图" aria-label="甘特图" :aria-pressed="viewMode === 'gantt'" @click="viewMode = 'gantt'"><GitBranch :size="15" /><span>甘特图</span></button>
            </div>
            <button
              v-if="viewMode === 'tasks' && canToggleCompleted"
              class="header-icon completed-toggle"
              type="button"
              :class="{ active: showCompleted }"
              :title="showCompleted ? '隐藏已完成事项' : '显示已完成事项'"
              role="checkbox"
              aria-label="显示已完成事项"
              :aria-checked="showCompleted"
              @click="store.toggleCompletedVisibility()"
            >
              <SquareCheck v-if="showCompleted" :size="17" />
              <Square v-else :size="17" />
            </button>
            <button class="header-icon filter-toggle" type="button" :class="{ active: filtersOpen || hasActiveFilters }" title="筛选事项" aria-label="筛选事项" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">
              <SlidersHorizontal :size="16" /><span>筛选</span>
            </button>
            <div v-if="viewMode === 'tasks'" ref="sortControl" class="task-sort-control" @keydown.esc="sortMenuOpen = false">
              <button
                class="header-icon sort-toggle"
                type="button"
                :title="`归类与排序：${groupLabel} · ${sortLabel}`"
                :aria-label="`归类与排序，当前${groupLabel}，${sortLabel}`"
                :aria-expanded="sortMenuOpen"
                aria-haspopup="menu"
                @click="sortMenuOpen = !sortMenuOpen"
              >
                <ArrowDownUp :size="16" /><span>排序</span>
              </button>
              <div v-if="sortMenuOpen" class="task-sort-menu" role="menu" aria-label="归类与排序">
                <div class="sort-menu-heading">归类</div>
                <button
                  v-for="option in groupOptions"
                  :key="option.value"
                  type="button"
                  role="menuitemradio"
                  :aria-checked="groupBy === option.value"
                  @click="selectGroupBy(option.value)"
                >
                  <span>{{ option.label }}</span>
                  <Check v-if="groupBy === option.value" :size="14" />
                </button>
                <div class="sort-menu-sep" />
                <div class="sort-menu-heading">排序</div>
                <button
                  v-for="option in sortOptions"
                  :key="option.value"
                  type="button"
                  role="menuitemradio"
                  :aria-checked="sortMode === option.value"
                  @click="selectSortMode(option.value)"
                >
                  <span>{{ option.label }}</span>
                  <Check v-if="sortMode === option.value" :size="14" />
                </button>
              </div>
            </div>
            <button class="header-icon" type="button" :class="{ syncing: refreshing }" :title="refreshing ? '正在同步' : '同步任务'" :aria-label="refreshing ? '正在同步' : '同步任务'" :aria-busy="refreshing" @click="refreshTasks"><RefreshCw :size="16" /></button>
          </div>
        </header>
        <SecretaryStart v-if="viewMode === 'tasks'" />
        <div v-if="filtersOpen" class="task-filters" @mousedown.stop>
          <label>
            <span>时间</span>
            <select v-model="store.timeFilter" aria-label="时间范围筛选">
              <option value="all">全部</option>
              <option value="today">今天</option>
              <option value="tomorrow">明天</option>
              <option value="recent7">最近 7 天</option>
              <option value="day:-1">昨天</option>
              <option value="day:2">后天</option>
              <option value="next:3">3 天内</option>
              <option v-if="customRangeOption" :value="store.timeFilter">{{ customRangeOption }}</option>
              <option value="overdue">已逾期</option>
              <option value="unscheduled">未安排</option>
            </select>
          </label>
          <label>
            <span>责任</span>
            <select v-model="store.responsibilityFilter" aria-label="责任筛选">
              <option value="all">全部</option>
              <option value="mine">我负责</option>
              <option value="assigned">我分配</option>
              <option value="created">我创建</option>
            </select>
          </label>
          <label>
            <span>状态</span>
            <select v-model="store.statusFilter" aria-label="处理状态筛选">
              <option value="all">全部</option>
              <option value="todo">待办中</option>
              <option value="doing">进行中</option>
              <option value="done">已完成</option>
            </select>
          </label>
          <label>
            <span>关注项</span>
            <select v-model="store.attentionFilter" aria-label="关注项筛选">
              <option value="all">全部</option>
              <option value="review">待我确认</option>
              <option value="risk">有风险</option>
              <option value="waiting">等待结果</option>
            </select>
          </label>
          <button v-if="store.selectedListId" class="clear-filters" type="button" @click="store.listFilter = 'all'">{{ listName }} ×</button>
          <button v-if="hasActiveFilters" class="clear-filters" type="button" @click="clearFilters">清除筛选</button>
        </div>
        <div v-else-if="secondaryFilters.length" class="active-filters" role="group" aria-label="当前筛选">
          <button v-for="item in secondaryFilters" :key="item.key" type="button" :aria-label="`取消筛选：${item.label}`" @click="store[item.key] = 'all'">
            <span>{{ item.label }}</span><X :size="13" />
          </button>
        </div>
        <template v-if="viewMode === 'tasks'">
        <div v-if="canCreate" class="quick-add">
          <Plus :size="17" />
          <QuickTaskEntry :base-task="quickTaskDefaults" @submit="addTask" />
        </div>
        <div v-if="store.error" class="error-banner">{{ store.error }}</div>
        <div class="task-list-body">
        <section v-if="overdueTaskCount" class="overdue-section" data-testid="overdue-section">
          <div class="overdue-section-header">
            <button
              class="overdue-toggle"
              type="button"
              data-testid="overdue-toggle"
              title="展开或收起已过期事项"
              :aria-expanded="overdueExpanded"
              @click="store.toggleOverdueVisibility()"
            >
              <ChevronDown v-if="overdueExpanded" :size="15" />
              <ChevronRight v-else :size="15" />
              <span>已过期</span>
              <em>{{ overdueTaskCount }}</em>
            </button>
            <button
              class="overdue-reschedule"
              type="button"
              data-testid="overdue-reschedule"
              title="将全部未完成的过期事项顺延至今天"
              aria-label="将全部未完成的过期事项顺延至今天"
              :disabled="rescheduling"
              @click="rescheduleDialogOpen = true"
            >
              <RotateCcw :size="13" />
              <span>顺延</span>
            </button>
          </div>
          <TaskTree
            v-if="overdueExpanded"
            class="overdue-tree"
            :tasks="filteredOverdueTasks"
            flat
            same-day-hierarchy
            :all-tasks="store.tasks"
            :selected-id="store.selectedTaskId"
            :hierarchy-enabled="hierarchyEnabled"
            :reorder-enabled="reorderEnabled"
            :sort-mode="sortMode"
            :transitioning-ids="store.completionTransitionIds"
            @select="selectTask"
            @view-task="navigateToTask"
            @complete="completeTask"
            @move="moveTask"
            @move-group="moveTaskGroup"
            @reorder-chain="reorderTaskChain"
            @insert-into-chain="insertTaskIntoChain"
            @move-to-sidebar="moveToSidebar"
            @request-chain-edit="openChainForEditing"
          />
          <div v-if="overdueExpanded && !filteredOverdueTasks.some((task) => !task.filterContext)" class="overdue-empty" data-testid="overdue-empty">
            当前筛选条件下没有匹配的过期事项
          </div>
        </section>
        <template v-if="groupedByTime">
          <section
            v-for="group in dateGroups"
            :key="group.key"
            class="task-date-group"
            :data-testid="`task-date-group-${group.key}`"
          >
            <button
              type="button"
              class="task-date-group-header"
              :aria-expanded="isDateGroupExpanded(group.stateKey)"
              @click="toggleDateGroup(group.stateKey)"
            >
              <ChevronDown v-if="isDateGroupExpanded(group.stateKey)" :size="14" />
              <ChevronRight v-else :size="14" />
              <strong>{{ group.label }}</strong>
              <em>{{ group.count }}</em>
            </button>
            <TaskTree
              v-if="isDateGroupExpanded(group.stateKey)"
              :tasks="group.tasks"
              :flat="!hierarchyEnabled"
              same-day-hierarchy
              :all-tasks="store.tasks"
              :selected-id="store.selectedTaskId"
              :hierarchy-enabled="hierarchyEnabled"
              :reorder-enabled="reorderEnabled"
              :sort-mode="sortMode"
              :transitioning-ids="store.completionTransitionIds"
              @select="selectTask"
              @view-task="navigateToTask"
              @complete="completeTask"
              @move="moveTask"
              @move-group="moveTaskGroup"
              @reorder-chain="reorderTaskChain"
              @insert-into-chain="insertTaskIntoChain"
              @move-to-sidebar="moveToSidebar"
              @request-chain-edit="openChainForEditing"
            />
          </section>
          <TaskTree v-if="!dateGroups.length" class="date-group-empty" :tasks="[]" />
        </template>
        <template v-else-if="groupedByList">
          <section
            v-for="group in listGroups"
            :key="group.key"
            class="task-date-group"
            :data-testid="`task-list-group-${group.key}`"
          >
            <button
              type="button"
              class="task-date-group-header"
              :aria-expanded="isDateGroupExpanded(group.stateKey)"
              @click="toggleDateGroup(group.stateKey)"
            >
              <ChevronDown v-if="isDateGroupExpanded(group.stateKey)" :size="14" />
              <ChevronRight v-else :size="14" />
              <span class="list-group-dot" :style="{ background: group.color }" />
              <strong>{{ group.label }}</strong>
              <em>{{ group.count }}</em>
            </button>
            <TaskTree
              v-if="isDateGroupExpanded(group.stateKey)"
              :tasks="group.tasks"
              :flat="!hierarchyEnabled"
              :all-tasks="store.tasks"
              :selected-id="store.selectedTaskId"
              :hierarchy-enabled="hierarchyEnabled"
              :reorder-enabled="reorderEnabled"
              :sort-mode="sortMode"
              :transitioning-ids="store.completionTransitionIds"
              @select="selectTask"
              @view-task="navigateToTask"
              @complete="completeTask"
              @move="moveTask"
              @move-group="moveTaskGroup"
              @reorder-chain="reorderTaskChain"
              @insert-into-chain="insertTaskIntoChain"
              @move-to-sidebar="moveToSidebar"
              @request-chain-edit="openChainForEditing"
            />
          </section>
          <TaskTree v-if="!listGroups.length" class="date-group-empty" :tasks="[]" />
        </template>
        <TaskTree
          v-if="!groupedByTime && !groupedByList"
          ref="taskTree"
          :tasks="regularCategoryTasks"
          :flat="!hierarchyEnabled"
          :same-day-hierarchy="false"
          :all-tasks="store.tasks"
          :selected-id="store.selectedTaskId"
          :hierarchy-enabled="hierarchyEnabled"
          :reorder-enabled="reorderEnabled"
          :sort-mode="sortMode"
          :transitioning-ids="store.completionTransitionIds"
          @select="selectTask"
          @view-task="navigateToTask"
          @complete="completeTask"
          @move="moveTask"
          @move-group="moveTaskGroup"
          @reorder-chain="reorderTaskChain"
          @insert-into-chain="insertTaskIntoChain"
          @move-to-sidebar="moveToSidebar"
          @request-chain-edit="openChainForEditing"
        />
        </div>
        </template>
        <div v-else-if="viewMode === 'gantt' && planRenderError" class="plan-error" role="alert">
          <strong>甘特图暂时无法展示</strong>
          <span>{{ planRenderError }}</span>
          <button type="button" @click="recoverPlanView">重新加载计划</button>
        </div>
        <ProjectPlanView v-else-if="viewMode === 'gantt'" :tasks="planTasks" :force-completed-visible="store.statusFilter === 'done'" @select="selectTask" />
        <TaskListView
          v-else
          :tasks="tableTasks"
          :all-tasks="store.tasks"
          :lists="store.lists"
          :selected-id="store.selectedTaskId"
          :base-task="quickTaskDefaults"
          :current-actor="store.snapshot.currentActor"
          :category="store.listFilter"
          :can-create="canCreate"
          @select="selectTask"
          @complete="completeTask"
          @move="moveTask"
          @submit="addTask"
          @edit-error="showToast"
        />
      </section>

      <CalendarView v-else-if="store.section === 'calendar'" @select="selectTask" />
      <PomodoroPanel v-else-if="store.section === 'pomodoro'" />

      <WorkbenchPanel v-else-if="store.section === 'workbench'" />
      <ContactsPanel v-else-if="store.section === 'contacts'" ref="contactsPanel" />
    </main>
    <TaskSearchDialog v-if="store.globalSearchOpen" :tasks="store.tasks" :lists="store.lists" @close="store.closeGlobalSearch()" @select="selectSearchTask" />
    <div v-if="showDetailPanel" class="pane-resizer detail-resizer" title="调整详情栏宽度" @pointerdown="beginResize('detail', $event)">
      <button
        class="pane-toggle detail-collapse-button"
        type="button" title="收起任务详情栏" aria-label="关闭详情"
        @click="collapseDetail"
      ><ChevronRight :size="16" /></button>
    </div>
    <button
      v-if="detailAvailable && !showDetailPanel && (store.section === 'tasks' || (store.selectedTask && detailCollapsed))"
      class="pane-toggle detail-expand-button"
      type="button"
      title="展开任务详情栏"
      aria-label="展开任务详情栏"
      :disabled="!store.selectedTask"
      @pointerdown="beginResize('detail', $event, true)"
      @click="expandPane('detail')"
    ><ChevronLeft :size="16" /></button>
    <TaskDetailPanel
      v-if="showDetailPanel"
      ref="detailPanel"
      :style="{ width: `${detailWidth}px`, minWidth: `${detailWidth}px` }"
      :task="store.selectedTask"
      @open-contact-creator="store.openContactCreator()"
      @view-task="navigateToTask"
    />
    <div v-if="sidebarDateMenu" class="sidebar-date-menu" @mousedown.stop>
      <strong>安排到最近 7 天</strong>
      <span>选择这组事项的具体时间</span>
      <button v-for="option in sidebarDateOptions" :key="option.label" type="button" @click="applySidebarDate(option.value)">{{ option.label }}</button>
      <label>自定义时间<input v-model="sidebarCustomDate" type="datetime-local" @change="applySidebarDate(sidebarCustomDate)" /></label>
      <button class="quiet" type="button" @click="sidebarDateMenu = null">取消</button>
    </div>
    <dialog v-if="sidebarDropDialog" ref="sidebarDialog" class="confirm-dialog sidebar-drop-dialog"
      aria-labelledby="sidebar-drop-title" @cancel.prevent="sidebarDropDialog = null">
      <template v-if="sidebarDropDialog.category === 'responsibility:assigned'">
        <h2 id="sidebar-drop-title">选择负责人</h2>
        <input v-model="ownerQuery" autofocus type="search" aria-label="搜索联系人" placeholder="搜索联系人" />
        <div class="sidebar-owner-options">
          <button v-for="contact in sidebarOwnerOptions" :key="contact.id" type="button"
            @click="confirmSidebarDrop(contact.id)">
            <UserRound :size="15" /><span>{{ contact.name }}</span><small v-if="contact.organization">{{ contact.organization }}</small>
          </button>
          <p v-if="!sidebarOwnerOptions.length">{{ store.contacts.length ? '没有匹配的联系人' : '暂无联系人' }}</p>
        </div>
      </template>
      <template v-else>
        <h2 id="sidebar-drop-title">{{ sidebarDropDialog.category === 'trash' ? '删除任务？' : '放弃任务？' }}</h2>
        <p>{{ sidebarDropDialog.category === 'trash' ? '任务会进入垃圾箱，之后可以恢复。子任务会一并移入。' : '任务会离开常用列表，但不会删除记录。子任务会一并放弃。' }}</p>
      </template>
      <div class="confirm-dialog-actions">
        <button type="button" class="dialog-cancel" @click="sidebarDropDialog = null">取消</button>
        <button v-if="sidebarDropDialog.category !== 'responsibility:assigned'" type="button"
          class="dialog-confirm" @click="confirmSidebarDrop()">{{ sidebarDropDialog.category === 'trash' ? '删除' : '放弃' }}</button>
      </div>
    </dialog>
    <div v-if="toast" class="toast">{{ toast }}</div>
    <div v-if="rescheduleDialogOpen" class="dialog-backdrop" @mousedown.self="rescheduleDialogOpen = false">
      <section class="confirm-dialog" role="dialog" aria-modal="true" aria-label="顺延至今天">
        <h2>顺延至今天</h2>
        <p>当前账号中 {{ overdueTaskCount }} 项未完成且已过期的事项将被顺延至今天。已完成和已放弃的事项不受影响。</p>
        <div class="confirm-dialog-actions">
          <button type="button" class="dialog-cancel" :disabled="rescheduling" @click="rescheduleDialogOpen = false">取消</button>
          <button type="button" class="dialog-confirm" :disabled="rescheduling" @click="confirmRescheduleOverdue">{{ rescheduling ? '顺延中…' : '顺延' }}</button>
        </div>
      </section>
    </div>
    <TaskContextMenu v-if="store.taskMenu" />
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onErrorCaptured, onMounted, ref, watch } from 'vue'
import { usePomodoro } from '@/composables/usePomodoro'
import { ArrowDownUp, Check, ChevronDown, ChevronLeft, ChevronRight, GitBranch, List, Minus, Plus, RefreshCcw, RefreshCw, RotateCcw, SlidersHorizontal, Square, SquareCheck, Table2, UserRound, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { customTimeFilterLabel } from '@/utils/time-filter'
import AppRail from './AppRail.vue'
import SecretaryStart from './SecretaryStart.vue'
import CalendarView from './CalendarView.vue'
import ContactsPanel from './ContactsPanel.vue'
import TaskDetailPanel from './TaskDetailPanel.vue'
import TaskTree from './TaskTree.vue'
import TaskContextMenu from './TaskContextMenu.vue'
import TaskSearchDialog from './TaskSearchDialog.vue'
import WorkbenchPanel from './WorkbenchPanel.vue'
import WorkspaceSidebar from './WorkspaceSidebar.vue'
import PomodoroPanel from './PomodoroPanel.vue'
import QuickTaskEntry from './QuickTaskEntry.vue'
import ProjectPlanView from './ProjectPlanView.vue'
import TaskListView from './TaskListView.vue'

const { state: pomodoroState } = usePomodoro()
const pomodoroImmersive = computed(() => pomodoroState.display === 'immersive')
const store = useBossStore()
const api = window.bosstodo
const detailPanel = ref(null)
const taskTree = ref(null)
const sortControl = ref(null)
const viewMode = ref('tasks')
const contactsPanel = ref(null)
const toast = computed(() => store.toast)
const sidebarDateMenu = ref(null)
const sidebarCustomDate = ref('')
const sidebarDropDialog = ref(null)
const sidebarDialog = ref(null)
const ownerQuery = ref('')
const sidebarOwnerOptions = computed(() => {
  const query = ownerQuery.value.trim().toLocaleLowerCase()
  return store.contacts.filter((contact) => [contact.name, contact.nickname, contact.organization, ...(contact.aliases || [])]
    .some((value) => value?.toLocaleLowerCase().includes(query)))
})
watch(sidebarDialog, (element) => element?.showModal())
const filtersOpen = ref(false)
const sortMenuOpen = ref(false)
// 归类 (how tasks pile up) and 排序 (order inside a pile) are remembered separately.
const viewOptionsKey = 'bosstodo:task-view-options:v1'
const sortMode = ref('time-asc')
const groupBy = ref('time')
try {
  const savedView = JSON.parse(localStorage.getItem(viewOptionsKey))
  if (['time-asc', 'time-desc'].includes(savedView?.sortMode)) sortMode.value = savedView.sortMode
  if (['time', 'list'].includes(savedView?.groupBy)) groupBy.value = savedView.groupBy
} catch { /* Default view options apply when storage is unavailable. */ }
watch([sortMode, groupBy], ([mode, group]) => {
  try { localStorage.setItem(viewOptionsKey, JSON.stringify({ sortMode: mode, groupBy: group })) } catch { /* Keep the choice in memory. */ }
})
const dateGroupExpanded = ref({})
const sidebarWidth = ref(160)
const detailWidth = ref(390)
const resizeState = ref(null)
const sidebarCollapsed = ref(false)
const detailCollapsed = ref(false)
const detailAvailable = computed(() => !pomodoroImmersive.value && store.section !== 'contacts')
const showDetailPanel = computed(() => detailAvailable.value && Boolean(store.selectedTask) && !detailCollapsed.value)
const expandedSidebarWidth = ref(160)
const expandedDetailWidth = ref(390)
let selectionRequest = 0
watch(() => store.selectedTaskId, () => { detailCollapsed.value = false }, { flush: 'sync' })
const refreshing = ref(false)
const rescheduleDialogOpen = ref(false)
const rescheduling = ref(false)
const planRenderError = ref('')
const SIDEBAR_MIN = 160
const SIDEBAR_MAX = 300
const DETAIL_MIN = 320
const DETAIL_MAX = 520
const COLLAPSE_DRAG_DISTANCE = 24
let unsubscribeTaskManagerOpen = null

const titles = {
  abandoned: '已放弃', trash: '垃圾箱'
}
const filterLabels = {
  today: '今天', tomorrow: '明天', recent7: '最近 7 天', overdue: '已逾期', unscheduled: '未安排',
  mine: '我负责', assigned: '我分配', created: '我创建',
  'day:-1': '昨天', 'day:2': '后天', 'next:3': '3 天内',
  todo: '待办中', doing: '进行中', paused: '已暂停', done: '已完成', review: '待我确认', risk: '有风险', waiting: '等待结果'
}
const listName = computed(() => store.selectedListId === 'inbox' ? '未分组'
  : store.lists.find(item => item.id === store.selectedListId)?.name || '分组')
const customRangeOption = computed(() => store.timeFilter.startsWith('next:') && store.timeFilter !== 'next:3' ? customTimeFilterLabel(store.timeFilter) : '')
const categoryTitle = computed(() => titles[store.category] || filterLabels[store.timeFilter] || customTimeFilterLabel(store.timeFilter)
  || (store.selectedListId ? listName.value : secondaryFilters.value.length ? '筛选结果' : '全部事项'))
const secondaryFilters = computed(() => {
  const items = ['responsibilityFilter', 'statusFilter', 'attentionFilter']
    .filter(key => store[key] !== 'all')
    .map(key => ({ key, label: filterLabels[store[key]] }))
  if (store.selectedListId && store.timeFilter !== 'all') items.unshift({ key: 'listFilter', label: listName.value })
  if (titles[store.category] && store.timeFilter !== 'all') items.unshift({ key: 'timeFilter', label: filterLabels[store.timeFilter] })
  return items
})
const matchedTaskCount = computed(() => store.categoryTasks.filter((task) => !task.filterContext).length)
const showCompleted = computed(() => store.showCompleted)
const hasActiveFilters = computed(() => store.timeFilter !== 'all' || store.listFilter !== 'all' || secondaryFilters.value.length > 0)
const overdueExpanded = computed(() => store.overdueExpandedByCategory[store.category] === true)
const showOverdueSection = computed(() => ['today', 'tomorrow', 'recent7'].includes(store.timeFilter))
const overdueTaskIds = computed(() => new Set(showOverdueSection.value ? store.overdueTasks.map((task) => task.id) : []))
function filterTaskTree(sourceTasks, excludedIds = new Set()) {
  const allTasks = store.tasks
  const byId = new Map(allTasks.map((task) => [task.id, task]))
  const visibleSource = sourceTasks.filter((task) => !excludedIds.has(task.id))
  const matchedIds = new Set(visibleSource.filter((task) => !task.filterContext).map((task) => task.id))
  // categoryTasks already carries ancestor rows as filterContext. Keep those
  // rows through the second-pass UI filters so date views retain hierarchy.
  const includedIds = new Set([
    ...matchedIds,
    ...visibleSource.filter((task) => task.filterContext).map((task) => task.id)
  ])
  for (const task of visibleSource) {
    if (!matchedIds.has(task.id)) continue
    let parentId = task.parentTaskId
    while (parentId) {
      const parent = byId.get(parentId)
      if (!parent) break
      includedIds.add(parent.id)
      parentId = parent.parentTaskId
    }
  }
  return visibleSource
    .filter((task) => includedIds.has(task.id))
    .map((task) => matchedIds.has(task.id) ? task : { ...task, filterContext: true })
}
const filteredCategoryTasks = computed(() => {
  return filterTaskTree(store.categoryTasks, overdueTaskIds.value)
})
const regularCategoryTasks = computed(() => filteredCategoryTasks.value)
const filteredOverdueTasks = computed(() => filterTaskTree(store.categoryOverdueTasks))
const overdueTaskCount = computed(() => showOverdueSection.value ? store.overdueTasks.length : 0)
const filteredTaskCount = computed(() => regularCategoryTasks.value.filter((task) => !task.filterContext).length)
const sortOptions = [
  { value: 'time-asc', label: '时间正序' },
  { value: 'time-desc', label: '时间倒序' }
]
const groupOptions = [
  { value: 'time', label: '按时间' },
  { value: 'list', label: '按分组' }
]
const sortLabel = computed(() => sortOptions.find((option) => option.value === sortMode.value)?.label || '时间正序')
const groupLabel = computed(() => groupOptions.find((option) => option.value === groupBy.value)?.label || '按时间')
// 按时间 applies in every time view, including 全部; tasks without a date get their own 待安排 section.
const groupedByTime = computed(() => groupBy.value === 'time')
const groupedByList = computed(() => groupBy.value === 'list')
const UNSCHEDULED_GROUP = 'unscheduled'
const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
function taskDate(task) {
  const value = task.dueAt || task.startAt || task.endAt
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
function localDateKey(date) {
  if (!date) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
function dateAtOffset(offset) {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() + offset)
  return date
}
function dateGroupLabel(key) {
  const date = new Date(`${key}T00:00:00`)
  const todayKey = localDateKey(dateAtOffset(0))
  const tomorrowKey = localDateKey(dateAtOffset(1))
  if (key === todayKey) return `今天，${weekdayLabels[date.getDay()]}`
  if (key === tomorrowKey) return `明天，${weekdayLabels[date.getDay()]}`
  return `${date.getMonth() + 1}月${date.getDate()}日，${weekdayLabels[date.getDay()]}`
}
const dateGroups = computed(() => {
  if (!groupedByTime.value) return []
  const buckets = new Map()
  const byId = new Map(regularCategoryTasks.value.map((task) => [task.id, task]))
  const tasks = regularCategoryTasks.value
  const matchedTasks = tasks.filter((item) => !item.filterContext)
  for (const task of matchedTasks) {
    const date = taskDate(task)
    const key = date ? localDateKey(date) : UNSCHEDULED_GROUP
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(task)
  }
  for (const task of matchedTasks) {
    const date = taskDate(task)
    const bucket = buckets.get(date ? localDateKey(date) : UNSCHEDULED_GROUP)
    const includedIds = new Set(bucket.map((item) => item.id))
    let parentId = task.parentTaskId
    while (parentId) {
      const parent = byId.get(parentId)
      if (!parent) break
      if (!includedIds.has(parent.id)) {
        bucket.push({ ...parent, filterContext: true })
        includedIds.add(parent.id)
      }
      parentId = parent.parentTaskId
    }
  }
  const keys = [...buckets.keys()]
    .filter((key) => key !== UNSCHEDULED_GROUP)
    .sort((a, b) => sortMode.value === 'time-desc' ? b.localeCompare(a) : a.localeCompare(b))
  // Unscheduled items need attention first, so 待安排 leads in ascending order and closes the list in descending order.
  if (buckets.has(UNSCHEDULED_GROUP)) keys[sortMode.value === 'time-desc' ? 'push' : 'unshift'](UNSCHEDULED_GROUP)
  return keys.map((key) => ({
    key,
    stateKey: `${store.timeFilter}:${key}`,
    label: key === UNSCHEDULED_GROUP ? '待安排' : dateGroupLabel(key),
    count: buckets.get(key).filter((task) => !task.filterContext).length,
    tasks: buckets.get(key)
  }))
})
function isDateGroupExpanded(key) {
  return dateGroupExpanded.value[key] !== false
}
function toggleDateGroup(key) {
  dateGroupExpanded.value = { ...dateGroupExpanded.value, [key]: !isDateGroupExpanded(key) }
}
// 按分组：one section per sidebar list, in the sidebar's order (未分组 first).
const listGroups = computed(() => {
  if (!groupedByList.value) return []
  const byId = new Map(store.tasks.map((task) => [task.id, task]))
  const buckets = new Map()
  for (const task of regularCategoryTasks.value.filter((item) => !item.filterContext)) {
    const key = task.listId || 'inbox'
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(task)
  }
  for (const task of regularCategoryTasks.value.filter((item) => !item.filterContext)) {
    const bucket = buckets.get(task.listId || 'inbox')
    const includedIds = new Set(bucket.map((item) => item.id))
    let parentId = task.parentTaskId
    while (parentId) {
      const parent = byId.get(parentId)
      if (!parent) break
      if (!includedIds.has(parent.id)) {
        bucket.push({ ...parent, filterContext: true })
        includedIds.add(parent.id)
      }
      parentId = parent.parentTaskId
    }
  }
  const order = new Map([...store.lists]
    .sort((a, b) => a.id === 'inbox' ? -1 : b.id === 'inbox' ? 1 : (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
    .map((list, index) => [list.id, index]))
  return [...buckets.entries()]
    .filter(([, items]) => items.some((item) => !item.filterContext))
    .sort((a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))
    .map(([key, items]) => {
      const list = store.lists.find((item) => item.id === key)
      return {
        key,
        stateKey: `list:${key}`,
        label: key === 'inbox' || !list ? '未分组' : list.name,
        color: key === 'inbox' || !list ? '#939eaf' : list.color || '#9aa4b2',
        count: items.filter((item) => !item.filterContext).length,
        tasks: items
      }
    })
})
function selectSortMode(mode) {
  sortMode.value = mode
  sortMenuOpen.value = false
}
function selectGroupBy(group) {
  groupBy.value = group
  sortMenuOpen.value = false
}
function closeSortMenuOutside(event) {
  if (!sortControl.value?.contains(event.target)) sortMenuOpen.value = false
}
const planTasks = computed(() => {
  return store.categoryTasksForPlan
})
const tableTasks = computed(() => store.categoryTasks)
const hierarchyEnabled = computed(() => store.timeFilter === 'all' || Boolean(store.selectedListId))
const reorderEnabled = computed(() => !['completed', 'abandoned', 'trash'].includes(store.category))
const taskSummary = computed(() => {
  const count = `${hasActiveFilters.value ? filteredTaskCount.value : matchedTaskCount.value} 个事项`
  return count
})
const canCreate = computed(() => !['completed', 'abandoned', 'trash'].includes(store.category) && store.statusFilter !== 'done')
const canToggleCompleted = computed(() => !['completed', 'abandoned', 'trash'].includes(store.category) && store.statusFilter !== 'done')

function clearFilters() {
  store.listFilter = 'all'
  store.timeFilter = 'all'
  store.responsibilityFilter = 'all'
  store.statusFilter = 'all'
  store.attentionFilter = 'all'
}

async function confirmRescheduleOverdue() {
  // The dialog promises all active overdue tasks, so do not let the current
  // list filters silently narrow the batch operation.
  const taskIds = store.overdueTasks.map((task) => task.id)
  if (!taskIds.length || rescheduling.value) return
  rescheduling.value = true
  try {
    const result = await api.tasks.rescheduleOverdue(taskIds)
    rescheduleDialogOpen.value = false
    await store.load({ keepSelection: true })
    showToast(`已将 ${result?.count ?? taskIds.length} 项顺延至今天`)
  } catch (error) {
    showToast(error.message || '顺延失败')
  } finally {
    rescheduling.value = false
  }
}

function recoverPlanView() {
  planRenderError.value = ''
  void refreshTasks()
}

onErrorCaptured((error, instance, info) => {
  const componentName = instance?.type?.name || instance?.type?.__name || ''
  if (componentName === 'ProjectPlanView' || info.includes('render')) {
    console.error('[BossTodo] 计划视图渲染失败', error, info)
    planRenderError.value = '请重新加载；任务资料仍然保留。'
    return false
  }
  return true
})

onMounted(async () => {
  document.body.style.pointerEvents = 'auto'
  document.addEventListener('pointerdown', closeSortMenuOutside)
  document.addEventListener('keydown', handlePomodoroEscape, true)
  const savedWidths = window.sessionStorage.getItem('bosstodo-pane-widths')
  if (savedWidths) {
    try {
      const parsed = JSON.parse(savedWidths)
      if (parsed.sidebarLayoutVersion === 2 && Number.isFinite(parsed.sidebar)) {
        sidebarWidth.value = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, parsed.sidebar))
        expandedSidebarWidth.value = sidebarWidth.value
      }
      if (Number.isFinite(parsed.detail)) {
        detailWidth.value = Math.max(DETAIL_MIN, Math.min(DETAIL_MAX, parsed.detail))
        expandedDetailWidth.value = detailWidth.value
      }
      sidebarCollapsed.value = parsed.sidebarCollapsed === true
    } catch {}
  }
  store.listen()
  await store.load({ keepSelection: false })
  const query = new URLSearchParams(window.location.hash.split('?')[1] || '')
  unsubscribeTaskManagerOpen = api.events.onTaskManagerOpen((payload) => {
    void openTaskManagerTarget(payload).catch((error) => showToast(error.message || '任务定位失败'))
  })
  await openTaskManagerTarget({ timeFilter: query.get('timeFilter'), taskId: query.get('taskId'), section: query.get('section') })
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', closeSortMenuOutside)
  document.removeEventListener('keydown', handlePomodoroEscape, true)
  endResize()
  store.stopListening()
  unsubscribeTaskManagerOpen?.()
})

function handlePomodoroEscape(event) {
  if (event.key !== 'Escape' || !pomodoroImmersive.value) return
  event.preventDefault()
  event.stopImmediatePropagation()
  void api.pomodoro.action('setDisplay', { display: 'normal' })
}

function beginResize(kind, event, collapsed = false) {
  if (event.button !== 0 || (kind === 'detail' && !store.selectedTask)) return
  resizeState.value = {
    kind,
    collapsed,
    startX: event.clientX,
    startSidebar: sidebarWidth.value,
    startDetail: detailWidth.value
  }
  if (!collapsed) document.body.classList.add('pane-resizing')
  window.addEventListener('pointermove', handleResize, true)
  window.addEventListener('pointerup', endResize, true)
  window.addEventListener('pointercancel', endResize, true)
}

function handleResize(event) {
  const current = resizeState.value
  if (!current) return
  const delta = event.clientX - current.startX
  if (current.collapsed) {
    const openingDistance = current.kind === 'sidebar' ? delta : -delta
    if (openingDistance >= COLLAPSE_DRAG_DISTANCE) {
      expandPane(current.kind)
      endResize()
    }
    return
  }
  if (current.kind === 'sidebar') {
    const next = current.startSidebar + delta
    if (next < SIDEBAR_MIN - COLLAPSE_DRAG_DISTANCE) {
      collapseSidebar(current.startSidebar)
      endResize()
      return
    }
    sidebarWidth.value = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, next))
    expandedSidebarWidth.value = sidebarWidth.value
  } else {
    const next = current.startDetail - delta
    if (next < DETAIL_MIN - COLLAPSE_DRAG_DISTANCE) {
      detailWidth.value = current.startDetail
      expandedDetailWidth.value = current.startDetail
      endResize()
      void collapseDetail()
      return
    }
    detailWidth.value = Math.max(DETAIL_MIN, Math.min(DETAIL_MAX, next))
    expandedDetailWidth.value = detailWidth.value
  }
}

function endResize() {
  if (!resizeState.value) return
  persistPaneWidths()
  resizeState.value = null
  document.body.classList.remove('pane-resizing')
  window.removeEventListener('pointermove', handleResize, true)
  window.removeEventListener('pointerup', endResize, true)
  window.removeEventListener('pointercancel', endResize, true)
}

function persistPaneWidths() {
  window.sessionStorage.setItem('bosstodo-pane-widths', JSON.stringify({
    sidebarLayoutVersion: 2,
    sidebar: sidebarWidth.value,
    detail: detailWidth.value,
    sidebarCollapsed: sidebarCollapsed.value
  }))
}

function collapseSidebar(width) {
  sidebarWidth.value = width
  expandedSidebarWidth.value = width
  sidebarCollapsed.value = true
  persistPaneWidths()
}

async function collapseDetail() {
  const panel = detailPanel.value
  const taskId = store.selectedTaskId
  const saved = await panel?.flushPending?.()
  if (saved !== false && panel === detailPanel.value && taskId === store.selectedTaskId) detailCollapsed.value = true
}

function expandPane(kind) {
  if (kind === 'sidebar') {
    sidebarCollapsed.value = false
    sidebarWidth.value = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, expandedSidebarWidth.value || SIDEBAR_MIN))
  } else {
    detailCollapsed.value = false
    detailWidth.value = Math.max(DETAIL_MIN, Math.min(DETAIL_MAX, expandedDetailWidth.value || 390))
  }
  persistPaneWidths()
}

async function refreshTasks() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await api.cloud.sync()
    await store.load({ keepSelection: true })
    showToast('已同步')
  } catch (error) {
    await store.load({ keepSelection: true }).catch(() => {})
    showToast(error.message || '同步失败')
  } finally {
    refreshing.value = false
  }
}

const quickTaskDefaults = computed(() => {
  const input = { listId: store.selectedListId || 'inbox', ownerType: 'boss' }
  if (['todo', 'doing'].includes(store.statusFilter)) input.status = store.statusFilter
  const customDay = /^day:(-?\d+)$/.exec(store.timeFilter)
  const dayOffset = store.timeFilter === 'today' ? 0 : store.timeFilter === 'tomorrow' ? 1
    : customDay ? Number(customDay[1]) : null
  if (dayOffset !== null) {
    const due = new Date()
    due.setDate(due.getDate() + dayOffset)
    due.setHours(0, 0, 0, 0)
    input.scheduleMode = 'date'
    input.dueAt = due.toISOString()
  }
  return input
})

async function addTask(payload, done) {
  try {
    await store.createTask({ ...quickTaskDefaults.value, ...payload })
    done()
  } catch (error) {
    done(error)
  }
}

async function selectTask(taskId) {
  const request = ++selectionRequest
  if (taskId === store.selectedTaskId) {
    if (taskId) detailCollapsed.value = false
    return
  }
  const saved = await detailPanel.value?.flushPending?.()
  if (saved !== false && request === selectionRequest) store.selectTask(taskId)
}

function clearSelectionOnBlank(event) {
  if (!store.selectedTaskId || event.defaultPrevented) return
  const target = event.target
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
  if (!target.closest('.task-list-body, .table-scroll, .timeline-shell, .plan-empty, .unplanned-section')) return
  if (target.closest('[data-task-id], button, input, select, textarea, a, [contenteditable], [role="separator"], [role="columnheader"], .group-header')) return
  void selectTask(null)
}

async function openTaskManagerTarget(payload = {}) {
  if (payload?.taskId && payload?.section !== 'workbench') {
    if (!store.tasks.some((task) => task.id === payload.taskId)) await store.load({ keepSelection: true })
    await navigateToTask(payload.taskId)
    return
  }
  if (['today', 'all'].includes(payload.timeFilter)) {
    store.category = 'all'
    store.timeFilter = payload.timeFilter
  }
  if (payload?.taskId) store.selectedTaskId = payload.taskId
  store.section = payload?.section === 'workbench' ? 'workbench' : 'tasks'
}

async function navigateToTask(taskId) {
  const saved = await detailPanel.value?.flushPending?.()
  if (saved === false) return
  const task = store.tasks.find((item) => item.id === taskId)
  if (!task) return
  const list = store.lists.find((item) => item.id === task.listId && item.id !== 'inbox')
  const category = task.isDeleted ? 'trash' : task.isAbandoned ? 'abandoned' : 'all'
  clearFilters()
  filtersOpen.value = false
  viewMode.value = 'tasks'
  store.section = 'tasks'
  store.category = category
  store.listFilter = list ? `list:${list.id}` : 'all'
  if (task.status === 'done' && !store.showCompleted) store.toggleCompletedVisibility()
  if (detailCollapsed.value) expandPane('detail')
  store.selectTask(taskId)
  await nextTick()
  await taskTree.value?.revealTask(taskId)
}

async function selectSearchTask(taskId) {
  store.closeGlobalSearch()
  await navigateToTask(taskId)
}

async function completeTask(task) {
  if (task.status === 'done') {
    try {
      await window.bosstodo.tasks.reopen(task.id)
      await store.load()
    } catch (error) {
      showToast(error.message)
    }
    return
  }
  store.beginCompletionTransition(task.id)
  try {
    await Promise.all([
      window.bosstodo.tasks.complete(task.id),
      new Promise((resolve) => setTimeout(resolve, 700))
    ])
    await playCompletionTone()
    await store.load()
  } catch (error) {
    showToast(error.message)
  } finally {
    store.endCompletionTransition(task.id)
  }
}

async function playCompletionTone() {
  try {
    const config = await api.config.get()
    if (config.notificationSound?.enabled === false) return
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) return
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    const now = context.currentTime
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(660, now)
    oscillator.frequency.exponentialRampToValueAtTime(880, now + 0.12)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.055, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start(now)
    oscillator.stop(now + 0.23)
    oscillator.addEventListener('ended', () => context.close().catch(() => {}), { once: true })
  } catch {
    // 音频不可用时不影响完成动作。
  }
}

async function moveTask(input) {
  try {
    await store.moveTask(input)
  } catch (error) {
    showToast(error.message)
  }
}

async function moveTaskGroup(input) {
  try {
    await store.moveTaskGroup(input)
  } catch (error) {
    showToast(error.message)
  }
}

async function reorderTaskChain(input) {
  try {
    await store.reorderTaskChain(input)
  } catch (error) {
    showToast(error.message)
  }
}

async function insertTaskIntoChain(input) {
  try {
    await store.insertTaskIntoChain(input)
  } catch (error) {
    showToast(error.message)
  }
}

function moveToSidebar({ taskIds = [], category }) {
  if (!taskIds.length) return
  if (['responsibility:assigned', 'abandoned', 'trash'].includes(category)) {
    ownerQuery.value = ''
    sidebarDropDialog.value = { taskIds, category }
    return
  }
  return applySidebarDrop({ taskIds, category })
}

function confirmSidebarDrop(contactId) {
  const drop = sidebarDropDialog.value
  sidebarDropDialog.value = null
  if (drop) return applySidebarDrop(drop, contactId)
}

async function applySidebarDrop({ taskIds, category }, contactId) {
  const tasks = taskIds.map((id) => store.tasks.find((task) => task.id === id))
    .filter((task) => task && !task.isDeleted && !task.isAbandoned)
  if (!tasks.length) return
  try {
    if (tasks.some((task) => task.id === store.selectedTaskId) && await detailPanel.value?.flushPending() === false) return
    if (category.startsWith('list:')) {
      const listId = category.slice(5)
      const moving = tasks.filter((task) => task.listId !== listId)
      if (!moving.length) return
      const ids = moving.map((task) => task.id)
      const orderedIds = store.tasks.filter((task) => !task.isDeleted && !task.parentTaskId && task.listId === listId)
        .sort((a, b) => a.sortOrder - b.sortOrder).map((task) => task.id).concat(ids)
      if (ids.length > 1) await store.moveTaskGroup({ taskIds: ids, listId, orderedIds })
      else await store.moveTask({ taskId: ids[0], listId, orderedIds })
      showToast(`已移动到分组，共 ${ids.length} 项`)
      return
    }
    if (category.startsWith('responsibility:')) {
      const ownerType = { 'responsibility:mine': 'boss', 'responsibility:assigned': 'contact' }[category]
      if (!ownerType || (ownerType === 'contact' && !contactId)) return
      for (const task of tasks) await api.tasks.update(task.id, { ownerType, ownerContactId: contactId || null })
      await store.load({ keepSelection: true })
      showToast('已更新负责人')
      return
    }
    if (category === 'done') {
      const pending = tasks.filter((task) => task.status !== 'done')
      if (!pending.length) return
      const results = []
      for (const task of pending) results.push(await api.tasks.complete(task.id))
      await store.load()
      await playCompletionTone()
      showToast(results.some((task) => task.status === 'pending_review') ? '已提交验收' : '已处理完成操作')
      return
    }
    if (category === 'abandoned' || category === 'trash') {
      const action = category === 'trash' ? 'delete' : 'abandon'
      for (const task of tasks) await api.tasks[action](task.id)
      await store.load()
      showToast(category === 'trash' ? '已删除，可在垃圾箱恢复' : '已放弃任务')
      return
    }
    if (category === 'today') {
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.shiftSchedule(task.id, { targetDate: new Date().toISOString() })))
      await store.load()
      showToast(`已移到今天，共 ${tasks.length} 项`)
      return
    }
    if (category === 'tomorrow') {
      const target = new Date()
      target.setDate(target.getDate() + 1)
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.shiftSchedule(task.id, { targetDate: target.toISOString() })))
      await store.load()
      showToast(`已移到明天，共 ${tasks.length} 项`)
      return
    }
    if (category === 'inbox') {
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.update(task.id, {
        scheduleMode: 'none',
        dueAt: null,
        startAt: null,
        endAt: null,
        reminders: [],
        repeatRule: null
      })))
      await store.load()
      showToast(`已放回收集箱，共 ${tasks.length} 项`)
      return
    }
    if (category === 'recent7') {
      sidebarDateMenu.value = { taskIds }
      sidebarCustomDate.value = toLocalDateTime(sidebarDateOptions.value[0].value)
      return
    }
    if (category === 'doing') {
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.start(task.id)))
      await store.load()
      showToast(`已开始，共 ${tasks.length} 项`)
      return
    }
    if (category === 'paused') {
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.pause(task.id)))
      await store.load()
      showToast(`已暂停，共 ${tasks.length} 项`)
      return
    }
    if (category === 'planned') {
      await Promise.all(tasks.map((task) => window.bosstodo.tasks.update(task.id, { status: 'todo', acceptanceStatus: 'none' })))
      await store.load()
      showToast(`已移到待办中，共 ${tasks.length} 项`)
    }
  } catch (error) {
    await store.load({ keepSelection: true }).catch(() => {})
    showToast(error.message || '移动事项失败')
  }
}

const sidebarDateOptions = computed(() => [1, 3, 7].map((days) => {
  const value = new Date()
  value.setDate(value.getDate() + days)
  value.setHours(9, 0, 0, 0)
  return { label: `${days === 1 ? '明天' : `${days} 天后`} 09:00`, value: value.toISOString() }
}))

function toLocalDateTime(value) {
  const date = new Date(value)
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 16)
}

async function applySidebarDate(value) {
  if (!sidebarDateMenu.value || !value) return
  const targetDate = new Date(value).toISOString()
  try {
    await Promise.all(sidebarDateMenu.value.taskIds.map((id) => window.bosstodo.tasks.shiftSchedule(id, { targetDate })))
    const count = sidebarDateMenu.value.taskIds.length
    sidebarDateMenu.value = null
    await store.load()
    showToast(`已安排到 ${new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(new Date(targetDate))}，共 ${count} 项`)
  } catch (error) {
    showToast(error.message || '安排时间失败')
  }
}

function openChainForEditing({ chainId } = {}) {
  clearFilters()
  store.category = 'all'
  void nextTick(() => taskTree.value?.unlockChain(chainId))
  showToast('已打开完整任务链，可以拖动调整顺序')
}

function showToast(message) {
  store.notify(message)
}
</script>

<style scoped>
.workspace.immersive .window-drag, .workspace.immersive .window-controls { display: none; }
.workspace.immersive .main-area { min-width: 0; }
.workspace { position: relative; width: 100vw; height: 100vh; display: flex; overflow: hidden; background: #f5f6f8; color: #303640; font-family: Inter, "Microsoft YaHei", "PingFang SC", sans-serif; letter-spacing: 0; user-select: none; }
.rail-wrap { position: relative; flex: none; }
.main-area { flex: 1; min-width: 0; height: 100%; position: relative; overflow: hidden; background: #fff; }
.pane-resizer { position: relative; z-index: 170; flex: 0 0 7px; width: 7px; margin: 0 -3px; cursor: col-resize; background: transparent; touch-action: none; }
.pane-resizer::after { content: ''; position: absolute; top: 0; bottom: 0; left: 3px; width: 1px; background: #dfe4eb; transition: background 120ms ease, width 120ms ease; }
.pane-resizer:hover::after, body.pane-resizing .pane-resizer::after { left: 2px; width: 3px; background: #8daae0; }
.pane-resizer::before { content: ''; position: absolute; top: 50%; left: 1px; width: 5px; height: 34px; transform: translateY(-50%); border-radius: 4px; background: transparent; transition: background 120ms ease; }
.pane-resizer:hover::before, body.pane-resizing .pane-resizer::before { background: #dbe7fb; }
.pane-toggle { position: absolute; z-index: 175; width: 22px; height: 24px; padding: 0; border: 1px solid #dfe4eb; border-radius: 5px; background: #fff; color: #718096; display: grid; place-items: center; cursor: pointer; touch-action: none; -webkit-app-region: no-drag; }
.pane-toggle:hover:not(:disabled) { background: #edf3ff; color: #376fe8; }
.pane-toggle:disabled { color: #a3abb7; }
.sidebar-expand-button, .sidebar-collapse-button, .detail-expand-button, .detail-collapse-button { top: 50%; }
.sidebar-expand-button { right: 0; transform: translate(50%, -50%); }
.sidebar-collapse-button, .detail-collapse-button { left: 50%; transform: translate(-50%, -50%); }
.detail-expand-button { right: 4px; transform: translateY(-50%); }
:global(body.pane-resizing) { cursor: col-resize !important; user-select: none !important; }
:global(body.pane-resizing *) { cursor: col-resize !important; }
.window-drag { position: absolute; z-index: 140; top: 0; left: 0; right: 0; height: 34px; -webkit-app-region: drag; pointer-events: auto; }
.task-window-drag { height: 12px; }
.window-controls { position: fixed; z-index: 1000; top: 0; right: 0; display: flex; pointer-events: none; -webkit-app-region: no-drag; }
.window-controls button { width: 38px; height: 32px; border: 0; background: transparent; color: #66707d; display: grid; place-items: center; pointer-events: auto; -webkit-app-region: no-drag; }
.window-controls button:hover { background: #e9edf2; }
.window-controls button.close:hover { color: #fff; background: #c84440; }
.tasks-section { height: 100%; display: flex; flex-direction: column; background: #fff; container-type: inline-size; }
.task-header { min-height: 68px; box-sizing: border-box; padding: 14px 16px 10px; border-bottom: 1px solid #e4e7eb; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.workspace:has(.detail-expand-button) .task-header { padding-top: 34px; }
.task-header > div:first-child { flex: 1 1 auto; min-width: 0; }
.task-header h1 { margin: 0; font-size: 20px; color: #252b34; }
.task-header h1, .task-header p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-header p { margin: 5px 0 0; font-size: 12px; color: #8a929d; }
.task-header-actions { display: flex; flex: none; align-items: center; gap: 6px; }
.task-sort-control { position: relative; flex: none; }
.task-sort-menu { position: absolute; z-index: 70; top: calc(100% + 6px); right: 0; width: 150px; padding: 4px; border: 1px solid #dfe4eb; border-radius: 6px; background: #fff; box-shadow: 0 8px 22px rgba(25, 36, 52, .16); }
.task-sort-menu button { width: 100%; min-height: 32px; padding: 0 8px; border: 0; border-radius: 4px; background: transparent; color: #4d5968; display: flex; align-items: center; justify-content: space-between; gap: 8px; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.task-sort-menu button:hover, .task-sort-menu button[aria-checked='true'] { background: #f0f4fa; color: #2f64d0; }
.sort-menu-heading { padding: 5px 8px 3px; color: #8a929d; font-size: 10px; letter-spacing: .04em; }
.sort-menu-sep { height: 1px; margin: 4px 6px; background: #e6ebf1; }
.list-group-dot { width: 9px; height: 9px; border-radius: 3px; flex: none; }
.view-switch { display: inline-flex; padding: 2px; border: 1px solid #dce2e9; border-radius: 6px; background: #f5f7f9; }
.view-switch button { min-width: 55px; height: 27px; padding: 0 7px; border: 0; border-radius: 4px; background: transparent; color: #7d8794; display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-size: 11px; cursor: pointer; }
.view-switch button.active { color: #2f64d0; background: #fff; box-shadow: 0 1px 3px rgba(38,54,77,.13); font-weight: 650; }
.header-icon { width: 32px; height: 32px; border: 0; border-radius: 5px; background: #f0f2f5; color: #667181; display: grid; place-items: center; cursor: pointer; }
.header-icon.active { color: #245fce; background: #eaf1ff; }
.filter-toggle { display: flex; align-items: center; gap: 5px; width: auto; padding: 0 9px; font-size: 12px; }
.sort-toggle { display: flex; align-items: center; gap: 5px; width: auto; padding: 0 9px; font-size: 12px; }
@container (max-width: 580px) {
  .view-switch button { min-width: 32px; }
  .view-switch button span, .filter-toggle span, .sort-toggle span { display: none; }
}
.header-icon.syncing :deep(svg) { animation: workspace-spin .8s linear infinite; }
.active-filters, .task-filters { flex: none; padding: 8px 16px; border-bottom: 1px solid #e5e8ec; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.active-filters button { max-width: 100%; display: flex; align-items: center; gap: 6px; padding: 5px 8px; color: #245fce; background: #edf3ff; font-size: 12px; border: 0; border-radius: 5px; }
.active-filters button:hover { background: #dce8ff; }
.active-filters span, .clear-filters { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-filters { min-height: 52px; background: #fbfcfd; gap: 8px 12px; }
.task-filters label { display: inline-flex; align-items: center; gap: 6px; color: #7d8794; font-size: 11px; }
.task-filters select { min-width: 86px; height: 30px; padding: 0 7px; border: 1px solid #dce2e9; border-radius: 5px; background: #fff; color: #4d5968; font-size: 12px; }
.clear-filters { height: 29px; padding: 0 9px; border: 0; border-radius: 5px; background: transparent; color: #376fe8; font-size: 11px; }
.clear-filters:hover { background: #edf3ff; }
.quick-add { min-height: 49px; padding: 7px 18px; border-bottom: 1px solid #e5e8ec; display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 7px; align-items: start; color: #76808d; }
.quick-add > svg { margin-top: 8px; }
.task-list-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
.task-list-body > :deep(.task-tree) { flex: 1; overflow-y: auto; }
.task-date-group { flex: 0 0 auto; margin: 0 18px; border-bottom: 1px solid #edf0f3; }
.task-date-group-header { width: 100%; min-height: 40px; padding: 0 5px; border: 0; background: transparent; color: #4e5968; display: flex; align-items: center; gap: 6px; text-align: left; cursor: pointer; }
.task-date-group-header:hover { background: #f8f9fb; }
.task-date-group-header strong { font-size: 13px; font-weight: 650; }
.task-date-group-header em { min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 9px; background: #f0f2f5; color: #788290; display: inline-grid; place-items: center; font-size: 10px; font-style: normal; font-weight: 600; }
.task-date-group :deep(.task-tree) { min-height: 0; overflow: visible; }
.date-group-empty { min-height: 220px; }
.overdue-section { flex: 0 0 auto; margin: 10px 18px 0; border: 1px solid #f1d7c8; border-radius: 6px; background: #fffaf6; overflow: hidden; }
.overdue-section-header { min-height: 38px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 9px 0 4px; border-bottom: 1px solid transparent; }
.overdue-section:has(.overdue-tree), .overdue-section:has(.overdue-empty) .overdue-section-header { border-bottom-color: #f1e0d5; }
.overdue-toggle, .overdue-reschedule { border: 0; background: transparent; color: #8a4b32; cursor: pointer; }
.overdue-toggle { min-width: 0; min-height: 30px; padding: 0 5px; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 650; }
.overdue-toggle:hover { color: #6f3825; background: #fff0e7; border-radius: 4px; }
.overdue-toggle em { min-width: 19px; height: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; display: inline-grid; place-items: center; background: #f6d8c7; color: #86432b; font-size: 10px; font-style: normal; font-weight: 700; }
.overdue-reschedule { min-height: 28px; padding: 0 7px; display: inline-flex; align-items: center; gap: 4px; color: #a45a3b; font-size: 11px; }
.overdue-reschedule:hover:not(:disabled) { background: #fff0e7; border-radius: 4px; color: #7e3c27; }
.overdue-reschedule:disabled { cursor: wait; opacity: .55; }
.overdue-tree { min-height: 0; max-height: 310px; overflow-y: auto; }
.overdue-empty { padding: 18px 14px 20px; color: #9b8174; font-size: 11px; text-align: center; }
.dialog-backdrop { position: fixed; z-index: 220; inset: 0; display: grid; place-items: center; padding: 24px; background: rgba(28, 35, 46, .26); }
.confirm-dialog { width: min(420px, 100%); box-sizing: border-box; padding: 20px; border: 1px solid #e1e5eb; border-radius: 8px; background: #fff; box-shadow: 0 18px 44px rgba(25, 36, 52, .22); }
.confirm-dialog h2 { margin: 0; color: #252b34; font-size: 17px; }
.confirm-dialog p { margin: 10px 0 18px; color: #697483; font-size: 12px; line-height: 1.65; }
.confirm-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
.sidebar-drop-dialog { margin: auto; }
.sidebar-drop-dialog::backdrop { background: rgba(28, 35, 46, .26); }
.sidebar-drop-dialog input { width: 100%; box-sizing: border-box; margin: 12px 0 4px; padding: 7px 9px; border: 1px solid #dfe4eb; border-radius: 4px; font: inherit; user-select: text; }
.sidebar-owner-options { max-height: min(240px, 36vh); overflow: auto; margin-bottom: 10px; }
.sidebar-owner-options button { width: 100%; padding: 8px; border: 0; border-radius: 4px; background: transparent; color: #374356; display: flex; align-items: center; gap: 8px; font: inherit; text-align: left; cursor: pointer; }
.sidebar-owner-options button:hover { background: #edf3ff; }
.sidebar-owner-options small { color: #748196; }
.dialog-cancel, .dialog-confirm { min-height: 32px; padding: 0 13px; border-radius: 5px; font: inherit; font-size: 12px; cursor: pointer; }
.dialog-cancel { border: 1px solid #dfe4eb; background: #fff; color: #667181; }
.dialog-confirm { border: 1px solid #376fe8; background: #376fe8; color: #fff; }
.dialog-cancel:hover:not(:disabled) { background: #f6f8fb; }
.dialog-confirm:hover:not(:disabled) { background: #2d5fca; }
.dialog-cancel:disabled, .dialog-confirm:disabled { cursor: wait; opacity: .6; }
.error-banner { padding: 7px 18px; color: #a44340; background: #fff0f0; font-size: 12px; }
.plan-error { flex: 1; display: grid; place-content: center; justify-items: center; gap: 9px; color: #9099a5; background: #fff; }
.plan-error strong { color: #4e5b6c; font-size: 15px; }
.plan-error span { font-size: 12px; }
.plan-error button { min-height: 32px; padding: 0 12px; border: 1px solid #cdd9ee; border-radius: 5px; background: #f4f7fd; color: #376fe8; font: inherit; cursor: pointer; }
.plan-error button:hover { border-color: #88a8e4; background: #eaf1ff; }
.toast { position: fixed; z-index: 200; left: 50%; bottom: 28px; transform: translateX(-50%); max-width: 520px; padding: 10px 15px; border-radius: 6px; color: #fff; background: #303844; box-shadow: 0 8px 24px rgba(20,27,38,.22); font-size: 12px; }
.sidebar-date-menu { position: fixed; z-index: 210; top: 174px; left: 235px; width: 206px; padding: 12px; border: 1px solid #dce3ed; border-radius: 7px; background: #fff; box-shadow: 0 12px 28px rgba(30,42,62,.18); display: grid; gap: 7px; }
.sidebar-date-menu strong { color: #343d4b; font-size: 12px; }
.sidebar-date-menu > span { color: #929aa5; font-size: 10px; }
.sidebar-date-menu > button { min-height: 30px; border: 1px solid #e1e6ed; border-radius: 4px; color: #526071; background: #fafbfc; text-align: left; padding: 0 9px; font-size: 11px; }
.sidebar-date-menu > button:hover { border-color: #9eb7e8; color: #2f66d6; background: #f2f6ff; }
.sidebar-date-menu label { display: grid; gap: 4px; color: #7d8794; font-size: 10px; }
.sidebar-date-menu input { width: 100%; box-sizing: border-box; height: 30px; border: 1px solid #dfe4eb; border-radius: 4px; padding: 0 6px; color: #4c5663; font: inherit; }
.sidebar-date-menu .quiet { justify-content: center; border: 0; background: transparent; color: #969da7; text-align: center; }
@keyframes workspace-spin { to { transform: rotate(360deg); } }
</style>
