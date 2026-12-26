<script setup>
import { nextTick, ref, watch } from 'vue'
import { Cloud, KeyRound, ShieldCheck, UserRound } from 'lucide-vue-next'
import AccountSettings from './AccountSettings.vue'
import AgentAccessSettings from './AgentAccessSettings.vue'
import CloudSettings from './CloudSettings.vue'

const props = defineProps({
  initialSection: { type: String, default: 'profile' }
})

const sections = [
  { id: 'profile', label: '个人资料', icon: UserRound },
  { id: 'security', label: '登录与安全', icon: ShieldCheck },
  { id: 'sync', label: '云端同步', icon: Cloud },
  { id: 'agent', label: 'Agent 连接', icon: KeyRound }
]

function validSection(value) {
  return sections.some(item => item.id === value) ? value : 'profile'
}

const section = ref(validSection(props.initialSection))

watch(() => props.initialSection, value => {
  section.value = validSection(value)
})

function moveTab(event) {
  const index = sections.findIndex(item => item.id === section.value)
  let nextIndex = index
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % sections.length
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + sections.length) % sections.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = sections.length - 1
  else return

  event.preventDefault()
  section.value = sections[nextIndex].id
  nextTick(() => document.querySelector(`[data-account-tab="${section.value}"]`)?.focus())
}
</script>

<template>
  <section class="account-center" aria-label="账号中心">
    <header class="account-center-heading">
      <div>
        <h1>账号中心</h1>
      </div>
    </header>
    <div class="account-center-body">
      <nav class="account-subnav" role="tablist" aria-label="账号中心导航" @keydown="moveTab">
        <button
          v-for="item in sections"
          :id="`account-tab-${item.id}`"
          :key="item.id"
          :data-account-tab="item.id"
          type="button"
          role="tab"
          :aria-selected="section === item.id"
          :aria-controls="`account-panel-${item.id}`"
          :tabindex="section === item.id ? 0 : -1"
          :class="{ active: section === item.id }"
          @click="section = item.id"
        >
          <component :is="item.icon" :size="16" />
          <span><strong>{{ item.label }}</strong></span>
        </button>
      </nav>
      <div :id="`account-panel-${section}`" class="account-content" role="tabpanel" :aria-labelledby="`account-tab-${section}`" tabindex="0">
        <AccountSettings v-if="section === 'profile' || section === 'security'" :key="`account-settings-${section}`" :initial-section="section" />
        <CloudSettings v-else-if="section === 'sync'" key="cloud-settings" @connect-agent="section = 'agent'" />
        <AgentAccessSettings v-else key="agent-settings" @sign-in="section = 'sync'" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.account-center { width: 100%; color: #303640; font-size: 13px; letter-spacing: 0; }
.account-center-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.account-center-heading h1 { margin: 0; font-size: 22px; }
.account-center-heading { margin-bottom: 12px; }
.account-center-body { display: grid; gap: 18px; align-items: start; }
.account-subnav { display: flex; gap: 4px; min-width: 0; overflow-x: auto; border-bottom: 1px solid #e2e7ed; }
.account-subnav button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 40px; padding: 0 11px; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; background: transparent; color: #5e6a79; text-align: left; white-space: nowrap; cursor: pointer; }
.account-subnav button:hover { color: #2b5fba; background: #f6f8fb; }
.account-subnav button.active { border-bottom-color: #376fe8; color: #245fce; background: transparent; }
.account-subnav button > svg { flex-shrink: 0; }
.account-subnav button span { min-width: 0; }
.account-subnav strong { font-size: 12px; font-weight: 600; }
.account-subnav button:focus-visible, .account-content:focus-visible { outline: 2px solid #7da2ee; outline-offset: 2px; }
.account-content { min-width: 0; max-width: 720px; }
@media (max-width: 620px) {
  .account-subnav { scrollbar-width: thin; }
  .account-subnav button { padding: 0 8px; }
}
</style>
