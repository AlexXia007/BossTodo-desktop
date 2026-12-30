import { defineStore } from 'pinia'
import { isTaskBeforeToday } from '@/utils/schedule-time'
import { matchesResponsibility } from '@/utils/task-responsibility'
import { customTimeFilterRange } from '@/utils/time-filter'

function dayRange(offset = 0) {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() + offset)
  const end = new Date(start)
  end.setHours(23, 59, 59, 999)
  return { start, end }
}

function todayRange() {
  return dayRange(0)
}

function taskHasSchedule(task) {
  return Boolean(task.dueAt || task.startAt || task.endAt)
}

function filterListId(state) {
  if (state.listFilter === 'inbox') return 'inbox'
  if (state.listFilter?.startsWith('list:')) return state.listFilter.slice(5)
  return null
}

function matchesTimeFilter(task, filter, ranges, now) {
  const { start, end, tomorrowStart, tomorrowEnd, weekEnd } = ranges
  const due = task.dueAt ? new Date(task.dueAt) : null
  if (filter === 'today') return due && due >= start && due <= end
  if (filter === 'tomorrow') return due && due >= tomorrowStart && due <= tomorrowEnd
  if (filter === 'recent7') return due && due >= start && due <= weekEnd
  if (filter === 'overdue') return isTaskBeforeToday(task, now)
  if (filter === 'unscheduled') return !taskHasSchedule(task)
  const customRange = customTimeFilterRange(filter, now)
  if (customRange) return Boolean(due && due >= customRange.start && due <= customRange.end)
  return true
}

function matchesBaseFilters(state, task, ranges, now, { ignoreTime = false } = {}) {
  const listId = filterListId(state)
  if (listId && (task.listId || 'inbox') !== listId) return false
  if (state.responsibilityFilter !== 'all'
    && !matchesResponsibility(task, `responsibility:${state.responsibilityFilter}`, state.snapshot.currentActor)) return false
  if (state.statusFilter === 'done' && task.status !== 'done') return false
  if (state.statusFilter !== 'all' && state.statusFilter !== 'done'
    && (task.status === 'done' || task.status !== state.statusFilter)) return false
  if (!ignoreTime && !matchesTimeFilter(task, state.timeFilter, ranges, now)) return false
  if (state.attentionFilter !== 'all') {
    const attention = state.attentionFilter
    if (attention === 'review' && task.status !== 'pending_review') return false
    if (attention === 'waiting' && !(state.workbench.delegated || []).some((item) => item.id === task.id)) return false
    if (attention === 'risk' && !(state.workbench.risk || []).some((item) => item.id === task.id)) return false
  }
  return true
}

function buildFilterRanges() {
  const { start, end } = todayRange()
  const { start: tomorrowStart, end: tomorrowEnd } = dayRange(1)
  const weekEnd = new Date(end)
  weekEnd.setDate(weekEnd.getDate() + 6)
  return { start, end, tomorrowStart, tomorrowEnd, weekEnd }
}

function shouldKeepArchiveTask(state, task) {
  if (state.category === 'trash') return task.isDeleted
  if (state.category === 'abandoned') return task.isAbandoned
  if (state.category === 'completed') return task.status === 'done'
  return !task.isDeleted && !task.isAbandoned
}

function includeAncestors(state, matchedTasks, { allowDeleted = false, allowAbandoned = false } = {}) {
  const matchedIds = new Set(matchedTasks.map((task) => task.id))
  const includedIds = new Set(matchedIds)
  const byId = new Map(state.snapshot.tasks.map((task) => [task.id, task]))
  for (const task of matchedTasks) {
    let parentId = task.parentTaskId
    while (parentId) {
      const parent = byId.get(parentId)
      if (!parent) break
      if (!allowDeleted && parent.isDeleted) break
      if (!allowAbandoned && parent.isAbandoned) break
      includedIds.add(parent.id)
      parentId = parent.parentTaskId
    }
  }
  return state.snapshot.tasks
    .filter((task) => includedIds.has(task.id))
    .map((task) => matchedIds.has(task.id) ? task : { ...task, filterContext: true })
}

function completedVisibilityKey(state) {
  return state.category === 'all' ? state.timeFilter : state.category
}

function filteredTasks(state, { forPlan = false } = {}) {
  const ranges = buildFilterRanges()
  const now = new Date()
  const completionContext = forPlan ? new Set() : completedContextIds(state.snapshot.tasks)
  const transitions = new Set(state.completionTransitionIds)
  const showCompleted = Boolean(state.showCompletedByCategory[completedVisibilityKey(state)])
  const matchedTasks = state.snapshot.tasks.filter((task) => {
    if (!shouldKeepArchiveTask(state, task)) return false
    if (!matchesBaseFilters(state, task, ranges, now)) return false
    if (state.category === 'trash' || state.category === 'abandoned' || state.category === 'completed') return true
    if (forPlan || state.statusFilter === 'done' || task.status !== 'done') return true
    return showCompleted || transitions.has(task.id) || completionContext.has(task.id)
  })
  return includeAncestors(state, matchedTasks, {
    allowDeleted: state.category === 'trash',
    allowAbandoned: state.category === 'abandoned'
  })
}

function completedContextIds(tasks) {
  const activeTasks = tasks.filter((task) => !task.isDeleted && !task.isAbandoned)
  const byId = new Map(activeTasks.map((task) => [task.id, task]))
  const neighbours = new Map(activeTasks.map((task) => [task.id, new Set()]))
  for (const task of activeTasks) {
    for (const dependencyId of task.dependencyIds || []) {
      if (!byId.has(dependencyId)) continue
      neighbours.get(task.id).add(dependencyId)
      neighbours.get(dependencyId).add(task.id)
    }
  }

  const keep = new Set()
  const visited = new Set()
  for (const task of activeTasks) {
    if (visited.has(task.id)) continue
    const component = []
    const queue = [task.id]
    visited.add(task.id)
    while (queue.length) {
      const id = queue.shift()
      component.push(id)
      for (const neighbourId of neighbours.get(id) || []) {
        if (visited.has(neighbourId)) continue
        visited.add(neighbourId)
        queue.push(neighbourId)
      }
    }
    if (component.length > 1 && component.some((id) => byId.get(id)?.status !== 'done')) {
      component.filter((id) => byId.get(id)?.status === 'done').forEach((id) => keep.add(id))
    }
  }
  for (const task of activeTasks) {
    if (task.status !== 'done' || !task.parentTaskId) continue
    const parent = byId.get(task.parentTaskId)
    if (parent && parent.status !== 'done') keep.add(task.id)
  }
  return keep
}

export const useBossStore = defineStore('bosstodo', {
  state: () => ({
    snapshot: { tasks: [], tree: [], lists: [], contacts: [], contactRelationTags: [], counts: {} },
    workbench: { mine: [], followup: [], review: [], delegated: [], risk: [] },
    section: 'tasks',
    category: 'all',
    timeFilter: 'all',
    responsibilityFilter: 'all',
    statusFilter: 'all',
    attentionFilter: 'all',
    listFilter: 'all',
    showCompletedByCategory: {},
    overdueExpandedByCategory: {},
    contactEditorRequest: 0,
    contactEditorName: '',
    completionTransitionIds: [],
    selectedTaskId: null,
    globalSearchOpen: false,
    taskMenu: null,
    toast: '',
    pomodoroTaskId: null,
    loading: false,
    error: '',
    unsubscribe: null,
    loadRequestId: 0
  }),
  getters: {
    tasks: (state) => state.snapshot.tasks,
    lists: (state) => state.snapshot.lists,
    contacts: (state) => state.snapshot.contacts,
    contactRelationTags: (state) => state.snapshot.contactRelationTags || [],
    counts: (state) => state.snapshot.counts,
    responsibilityCounts(state) {
      const active = state.snapshot.tasks.filter(task => !task.isDeleted && !task.isAbandoned && task.status !== 'done')
      return Object.fromEntries(['all', 'mine', 'assigned', 'created'].map(key => [
        `responsibility:${key}`, active.filter(task => matchesResponsibility(task, `responsibility:${key}`, state.snapshot.currentActor)).length
      ]))
    },
    selectedTask(state) {
      return state.snapshot.tasks.find((task) => task.id === state.selectedTaskId) || null
    },
    selectedListId(state) {
      return state.listFilter?.startsWith('list:') ? state.listFilter.slice(5) : null
    },
    showCompleted(state) {
      return Boolean(state.showCompletedByCategory[completedVisibilityKey(state)])
    },
    overdueTasks(state) {
      const now = new Date()
      const ranges = buildFilterRanges()
      return state.snapshot.tasks.filter((task) => !task.isDeleted
        && !task.isAbandoned
        && task.status !== 'done'
        && matchesBaseFilters(state, task, ranges, now, { ignoreTime: true })
        && state.attentionFilter !== 'review'
        && isTaskBeforeToday(task, now))
    },
    categoryOverdueTasks(state) {
      if (!['today', 'tomorrow', 'recent7'].includes(state.timeFilter)) return []
      const now = new Date()
      const ranges = buildFilterRanges()
      const overdueIds = new Set(state.snapshot.tasks
        .filter((task) => !task.isDeleted
          && !task.isAbandoned
          && task.status !== 'done'
          && matchesBaseFilters(state, task, ranges, now, { ignoreTime: true })
          && isTaskBeforeToday(task, now))
        .map((task) => task.id))
      return includeAncestors(state, state.snapshot.tasks.filter((task) => overdueIds.has(task.id)))
    },
    categoryTasks(state) {
      return filteredTasks(state)
    },
    categoryTasksForPlan(state) {
      return filteredTasks(state, { forPlan: true })
    }
  },
  actions: {
    async load({ keepSelection = true } = {}) {
      const requestId = ++this.loadRequestId
      this.loading = true
      this.error = ''
      try {
        const [snapshot, workbench] = await Promise.all([
          window.bosstodo.snapshot({ includeDeleted: true }),
          window.bosstodo.workbench()
        ])
        if (requestId !== this.loadRequestId) return
        this.snapshot = snapshot
        this.workbench = workbench
        if (!keepSelection || !snapshot.tasks.some((task) => task.id === this.selectedTaskId)) {
          this.selectedTaskId = null
        }
      } catch (error) {
        if (requestId !== this.loadRequestId) return
        this.error = error.message || String(error)
        throw error
      } finally {
        if (requestId === this.loadRequestId) this.loading = false
      }
    },
    listen() {
      this.unsubscribe?.()
      this.unsubscribe = window.bosstodo.events.onChanged(() => this.load())
    },
    stopListening() {
      this.unsubscribe?.()
      this.unsubscribe = null
    },
    selectTask(id) {
      this.selectedTaskId = id
    },
    openGlobalSearch() {
      this.globalSearchOpen = true
    },
    closeGlobalSearch() {
      this.globalSearchOpen = false
    },
    openTaskMenu(menu) {
      this.taskMenu = menu
    },
    closeTaskMenu() {
      this.taskMenu = null
    },
    notify(message) {
      this.toast = String(message || '')
      clearTimeout(this.toastTimer)
      this.toastTimer = setTimeout(() => { this.toast = '' }, 3200)
    },
    async startPomodoro(taskId) {
      this.pomodoroTaskId = taskId
      this.section = 'pomodoro'
      this.taskMenu = null
      if (window.bosstodo?.pomodoro) {
        await window.bosstodo.pomodoro.action('setClock', { clock: 'pomodoro' })
        await window.bosstodo.pomodoro.action('start', { taskId })
      }
    },
    openContactCreator(name = '') {
      this.selectedTaskId = null
      this.section = 'contacts'
      this.contactEditorName = String(name || '')
      this.contactEditorRequest += 1
    },
    toggleCompletedVisibility() {
      const key = completedVisibilityKey(this)
      this.showCompletedByCategory = {
        ...this.showCompletedByCategory,
        [key]: !this.showCompleted
      }
    },
    toggleOverdueVisibility() {
      this.overdueExpandedByCategory = {
        ...this.overdueExpandedByCategory,
        [this.category]: !this.overdueExpandedByCategory[this.category]
      }
    },
    beginCompletionTransition(id) {
      if (!this.completionTransitionIds.includes(id)) this.completionTransitionIds.push(id)
    },
    endCompletionTransition(id) {
      this.completionTransitionIds = this.completionTransitionIds.filter((taskId) => taskId !== id)
    },
    async createTask(input) {
      const task = await window.bosstodo.tasks.create(input)
      await this.load()
      this.selectedTaskId = task.id
      return task
    },
    async updateTask(id, patch) {
      await window.bosstodo.tasks.update(id, patch)
      await this.load()
    },
    async moveTask(input) {
      await window.bosstodo.tasks.move(input)
      await this.load()
    },
    async moveTaskGroup(input) {
      await window.bosstodo.tasks.moveGroup(input)
      await this.load()
    },
    async reorderTaskChain(input) {
      await window.bosstodo.tasks.reorderChain(input)
      await this.load()
    },
    async insertTaskIntoChain(input) {
      await window.bosstodo.tasks.insertIntoChain(input)
      await this.load()
    },
    async taskAction(action, id, payload) {
      const handler = window.bosstodo.tasks[action]
      if (!handler) throw new Error(`未知事项动作：${action}`)
      await handler(id, payload)
      await this.load()
    }
  }
})
