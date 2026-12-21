import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './assets/v2-global.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)

app.config.errorHandler = (error, instance, info) => {
  console.error('[BossTodo Renderer]', error, info)
  window.bosstodo?.utils?.log(`[Renderer] ${error.message}`, error.stack)
}

window.addEventListener('unhandledrejection', (event) => {
  console.error('[BossTodo Renderer] 未处理异常:', event.reason)
  window.bosstodo?.utils?.log(`[Renderer] ${event.reason?.message || event.reason}`)
})

app.mount('#app')
