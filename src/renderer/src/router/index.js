import { createRouter, createWebHashHistory } from 'vue-router'

const MainView = () => import('../views/MainView.vue')
const SettingsView = () => import('../views/SettingsView.vue')
const TaskManagerView = () => import('../views/TaskManagerView.vue')
const TaskPanel = () => import('../components/float_view/TaskPanel.vue')

const routes = [
  {
    path: '/',
    name: 'Main',
    component: MainView,
    meta: {
      title: '主页'
    }
  },
  {
    path: '/task-manager',
    name: 'TaskManager',
    component: TaskManagerView,
    meta: {
      title: '任务管理'
    }
  },
  {
    path: '/settings',
    name: 'Settings',
    component: SettingsView,
    meta: {
      title: '设置'
    }
  },
  {
    path: '/task-panel',
    name: 'TaskPanel',
    component: TaskPanel,
    meta: {
      title: '任务面板'
    }
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

// 路由守卫
router.beforeEach((to, from, next) => {
  // 设置页面标题
  if (to.meta.title) {
    document.title = `${to.meta.title} - BossTodo`
  }
  next()
})

export default router
