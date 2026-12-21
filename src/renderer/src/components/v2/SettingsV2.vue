<template>
  <div class="settings-page">
    <header class="titlebar">
      <div><span>B</span><strong>设置</strong></div>
      <button title="关闭" @click="api.windows.close('settings')"><X :size="17" /></button>
    </header>
    <div class="settings-body">
      <nav aria-label="设置分类">
        <button v-for="item in tabs" :key="item.id" :aria-current="tab === item.id ? 'page' : undefined" :class="{ active: tab === item.id }" @click="tab = item.id"><component :is="item.icon" :size="17" />{{ item.label }}</button>
      </nav>
      <main>
        <section v-if="tab === 'general'">
          <h1>基础设置</h1>
          <div class="setting-row"><div><strong>开机启动</strong><small>登录 Windows 后启动 BossTodo</small></div><button class="toggle" :class="{ active: config.autoStart }" role="switch" :aria-checked="config.autoStart" aria-label="开机启动" @click="toggleAutoStart"><span /></button></div>
          <div class="setting-row"><div><strong>桌面悬浮入口</strong><small>显示 BossTodo 悬浮按钮</small></div><button class="toggle" :class="{ active: config.floatingVisible }" role="switch" :aria-checked="config.floatingVisible" aria-label="桌面悬浮入口" @click="toggleFloating"><span /></button></div>
          <div class="setting-row"><div><strong>通知声音</strong><small>提醒和完成事项时播放轻提示音</small></div><button class="toggle" :class="{ active: config.soundEnabled }" role="switch" :aria-checked="config.soundEnabled" aria-label="通知声音" @click="toggleSound"><span /></button></div>
          <div class="setting-row"><div><strong>仅日期事项的默认提醒</strong><small>没有具体时间时，按这个时刻触发“当天提醒”</small></div><label class="number-field"><select v-model="config.dateReminderTime" @change="saveDateReminderTime"><option v-for="option in timeOptions" :key="option" :value="option">{{ option }}</option></select></label></div>
          <div class="setting-row update-row"><div><strong>桌面自动更新</strong><small>{{ updateStatusLabel }}<span v-if="updateState.availableVersion"> · {{ updateState.availableVersion }}</span></small><progress v-if="updateState.status === 'downloading'" :value="updateState.progress" max="100" /></div><button class="primary" :disabled="checkingUpdate || updateState.status === 'downloading'" @click="checkUpdates"><RefreshCw :size="15" />{{ checkingUpdate ? '正在检查' : '检查更新' }}</button></div>
          <div class="setting-row"><div><strong>分享设备诊断信息</strong><small>向已登录云服务发送版本、系统、架构和同步状态；不含账号或事项内容</small></div><button class="toggle" :class="{ active: config.updateTelemetryEnabled }" role="switch" :aria-checked="config.updateTelemetryEnabled" aria-label="分享设备诊断信息" @click="toggleUpdateTelemetry"><span /></button></div>
          <p v-if="updateState.error" class="update-error" role="status">{{ updateState.error }}</p>
        </section>
        <section v-else-if="tab === 'focus'">
          <h1>番茄时间</h1><p class="intro">设置专注和休息的时长，以及专注时播放的背景声。</p>
          <div class="setting-row">
            <label for="ambient-sound"><strong>背景声</strong></label>
            <div class="sound-controls"><select id="ambient-sound" :value="pomo.ambientSound" @change="saveFocus('ambientSound', $event.target.value)"><option v-for="sound in sounds" :key="sound.id" :value="sound.id">{{ sound.label }}</option></select>
              <button type="button" class="listen" :disabled="pomo.ambientSound === 'none' || !pomo.ambientVolume" @click="focusAction(state.previewing ? 'stopPreview' : 'preview')">{{ state.previewing ? '停止试听' : '试听' }}</button>
            </div>
          </div>
          <div class="setting-row"><label for="ambient-volume"><strong>背景声音量</strong></label><div class="sound-controls"><input id="ambient-volume" :value="pomo.ambientVolume" type="range" min="0" max="100" @input="saveFocus('ambientVolume', Number($event.target.value))" /><output for="ambient-volume">{{ pomo.ambientVolume }}%</output></div></div>
          <p v-if="focusError || state.audioError" class="update-error" role="alert">{{ focusError || state.audioError }}</p>
          <div class="setting-row"><div><strong>番茄时长</strong><small>每个专注段的倒计时分钟数</small></div><label class="number-field"><input :value="pomo.focusMinutes" type="number" min="1" max="180" @change="saveFocus('focusMinutes', Number($event.target.value))" /><span>分钟</span></label></div>
          <div class="setting-row"><div><strong>短休息</strong><small>一个番茄结束后的休息</small></div><label class="number-field"><input :value="pomo.shortBreakMinutes" type="number" min="1" max="60" @change="saveFocus('shortBreakMinutes', Number($event.target.value))" /><span>分钟</span></label></div>
          <div class="setting-row"><div><strong>长休息</strong><small>连续多个番茄后的较长休息</small></div><label class="number-field"><input :value="pomo.longBreakMinutes" type="number" min="1" max="60" @change="saveFocus('longBreakMinutes', Number($event.target.value))" /><span>分钟</span></label></div>
          <div class="setting-row"><div><strong>长休息间隔</strong><small>几个番茄后进入长休息</small></div><label class="number-field"><input :value="pomo.longBreakEvery" type="number" min="1" max="12" @change="saveFocus('longBreakEvery', Number($event.target.value))" /><span>个</span></label></div>
          <div class="setting-row"><div><strong>自动开始下一个番茄</strong><small>休息结束后自动进入下一段专注</small></div><button class="toggle" :class="{ active: pomo.autoStartNext }" type="button" role="switch" :aria-checked="pomo.autoStartNext" aria-label="自动开始下一个番茄" @click="saveFocus('autoStartNext', !pomo.autoStartNext)"><span /></button></div>
          <div class="setting-row"><div><strong>自动休息</strong><small>番茄结束后不询问，直接开始休息</small></div><button class="toggle" :class="{ active: pomo.autoBreak }" type="button" role="switch" :aria-checked="pomo.autoBreak" aria-label="自动休息" @click="saveFocus('autoBreak', !pomo.autoBreak)"><span /></button></div>
        </section>
        <SecretaryPersonalizationSettings v-else-if="tab === 'personalization'" />
        <AccountCenter v-else-if="tab === 'account'" :initial-section="requestedSection" />
        <section v-else>
          <h1>数据管理</h1><p class="intro">管理这台电脑上的事项资料。清理前请确认不再需要其中的内容。</p>
          <div class="danger-zone"><div><strong>清空本机资料</strong><small>删除事项、联系人、清单、提醒和进展，无法恢复。</small></div><button @click="clearData"><Trash2 :size="15" />清空资料</button></div>
        </section>
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { usePomodoro } from '@/composables/usePomodoro'
import { sounds } from '@/composables/pomodoroSounds'
import { Database, RefreshCw, Settings2, Sparkles, Timer, Trash2, UserRound, X } from 'lucide-vue-next'
import AccountCenter from './AccountCenter.vue'
import SecretaryPersonalizationSettings from './SecretaryPersonalizationSettings.vue'

const api = window.bosstodo
const tabs = [{ id: 'general', label: '基础设置', icon: Settings2 }, { id: 'personalization', label: '秘书个性化', icon: Sparkles }, { id: 'account', label: '账号中心', icon: UserRound }, { id: 'focus', label: '番茄时间', icon: Timer }, { id: 'data', label: '数据管理', icon: Database }]
const tab = ref('general')
const requestedSection = ref('profile')
const config = reactive({ autoStart: false, floatingVisible: true, soundEnabled: true, dateReminderTime: '09:00', updateTelemetryEnabled: false })
const { state, action } = usePomodoro()
const pomo = computed(() => state.settings)
const focusError = ref('')
async function focusAction(name, payload) {
  focusError.value = ''
  try { await action(name, payload) } catch { focusError.value = '操作未完成，请重试。' }
}
function saveFocus(key, value) { return focusAction('updateSettings', { [key]: value }) }
watch(tab, () => { if (state.previewing) void focusAction('stopPreview') })
const updateState = reactive({ status: 'idle', currentVersion: '', availableVersion: null, progress: 0, error: '' })
const checkingUpdate = ref(false)
const updateStatusLabel = computed(() => ({
  idle: '正在读取更新状态', checking: '正在检查更新', current: `当前版本 ${updateState.currentVersion} 已是最新`,
  unconfigured: '登录云服务后自动检查更新', unsupported: '自动更新暂支持 Windows x64',
  available: '发现新版本，正在准备下载', downloading: `正在下载 ${Math.round(updateState.progress)}%`,
  downloaded: '新版本已就绪', withdrawn: '更新版本已撤回，未安装', error: '检查未完成，可稍后重试'
})[updateState.status] || '更新状态暂不可用')
const timeOptions = Array.from({ length: 48 }, (_, index) => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`)

function readRoute() {
  const params = new URLSearchParams(window.location.hash.split('?')[1] || '')
  const nextTab = params.get('tab')
  tab.value = ['general', 'personalization', 'account', 'focus', 'data'].includes(nextTab) ? nextTab : 'general'
  requestedSection.value = params.get('section') || 'profile'
}

onMounted(async () => {
  readRoute()
  window.addEventListener('hashchange', readRoute)
  const value = await api.config.get()
  config.autoStart = Boolean(value.autoStart)
  config.floatingVisible = value.floatingIcon?.visible !== false
  config.soundEnabled = value.notificationSound?.enabled !== false
  config.dateReminderTime = value.schedule?.defaultDateReminderTime || '09:00'
  config.updateTelemetryEnabled = Boolean(value.updateTelemetryEnabled)
  Object.assign(updateState, await api.app.getUpdateState())
  updateStateListener = api.events.onUpdateState((state) => Object.assign(updateState, state))
})
let updateStateListener = () => {}
onBeforeUnmount(() => { window.removeEventListener('hashchange', readRoute); updateStateListener() })
async function setAutoStart() { await api.app.setAutoStart(config.autoStart) }
async function saveFloating() { await api.config.set('floatingIcon.visible', config.floatingVisible) }
async function saveSound() { await api.config.set('notificationSound.enabled', config.soundEnabled) }
async function saveDateReminderTime() { await api.config.set('schedule.defaultDateReminderTime', config.dateReminderTime) }
async function toggleUpdateTelemetry() {
  config.updateTelemetryEnabled = !config.updateTelemetryEnabled
  await api.config.set('updateTelemetryEnabled', config.updateTelemetryEnabled)
  await api.app.checkForUpdates()
}
async function checkUpdates() {
  checkingUpdate.value = true
  try { Object.assign(updateState, await api.app.checkForUpdates()) }
  finally { checkingUpdate.value = false }
}
async function toggleAutoStart() { config.autoStart = !config.autoStart; await setAutoStart() }
async function toggleFloating() { config.floatingVisible = !config.floatingVisible; await saveFloating() }
async function toggleSound() { config.soundEnabled = !config.soundEnabled; await saveSound() }
async function clearData() {
  if (!window.confirm('确定清空这台电脑上的全部资料吗？这个操作无法恢复。')) return
  await api.data.clear()
}
</script>

<style scoped>
.settings-page { --settings-text: #303640; --settings-muted: #667282; --settings-subtle: #748091; --settings-border: #e3e7ec; --settings-field-border: #cbd3dd; --settings-accent: #376fe8; width: 100vw; height: 100vh; background: #f5f6f8; color: var(--settings-text); font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif; letter-spacing: 0; }
.titlebar { height: 44px; padding-left: 16px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #dce1e7; background: #fff; -webkit-app-region: drag; }
.titlebar div { display: flex; align-items: center; gap: 9px; }
.titlebar span { width: 23px; height: 23px; border-radius: 5px; background: #376fe8; color: white; display: grid; place-items: center; font-size: 11px; font-weight: 800; }
.titlebar strong { font-size: 13px; }
.titlebar button { width: 42px; height: 43px; border: 0; color: #6f7885; background: transparent; display: grid; place-items: center; -webkit-app-region: no-drag; }
.titlebar button:hover { background: #c84440; color: white; }
.settings-body { height: calc(100vh - 44px); display: grid; grid-template-columns: 190px minmax(0, 1fr); }
nav { padding: 16px 10px; border-right: 1px solid #dce1e7; background: #eef0f3; display: grid; align-content: start; gap: 3px; }
nav button { height: 38px; padding: 0 11px; border: 0; border-radius: 5px; background: transparent; color: #596371; display: flex; align-items: center; gap: 9px; text-align: left; cursor: pointer; }
nav button:hover { background: #e4e8ed; color: #36465a; }
nav button.active { background: #fff; color: #245fce; }
nav button:focus-visible, .titlebar button:focus-visible { outline: 2px solid #7da2ee; outline-offset: 2px; }
main { overflow-y: auto; min-width: 0; padding: 28px 34px; background: #fff; }
.settings-page main > section { max-width: 760px; }
main > section > h1, main :deep(.heading h1), main :deep(.account-center-heading h1) { margin: 0; font-size: 20px; font-weight: 650; line-height: 1.3; }
.intro { margin: 7px 0 22px; color: #667282; font-size: 12px; line-height: 1.55; }
.setting-row { min-height: 62px; border-bottom: 1px solid #e8ebef; display: flex; justify-content: space-between; align-items: center; gap: 20px; }
.setting-row > div { display: grid; gap: 5px; }
.setting-row strong { font-size: 13px; }
.setting-row small { color: #667282; font-size: 11px; line-height: 1.5; }
.toggle { position: relative; width: 36px; height: 20px; padding: 0; border: 0; border-radius: 10px; background: #c9d0d9; transition: background 140ms ease; }
.toggle span { position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(28, 38, 52, .2); transition: transform 140ms ease; }
.toggle.active { background: var(--settings-accent); }
.toggle.active span { transform: translateX(16px); }
.toggle:focus-visible { outline: 2px solid #7da2ee; outline-offset: 2px; }
.setting-row .sound-controls { display: flex; align-items: center; gap: 10px; }
.sound-controls output { width: 38px; text-align: right; font-variant-numeric: tabular-nums; }
.sound-controls input { accent-color: var(--settings-accent); }
.sound-controls select, .listen { height: 34px; padding: 0 10px; border: 1px solid var(--settings-field-border); border-radius: 5px; background: white; }
.listen { color: #245fce; }
.listen:disabled { color: #778292; }
code { color: #536174; background: #f0f2f5; border-radius: 4px; padding: 5px 7px; }
.api-status { height: 72px; border-top: 1px solid #e8ebef; border-bottom: 1px solid #e8ebef; display: flex; align-items: center; gap: 12px; }
.api-status > span { width: 10px; height: 10px; border-radius: 50%; background: #b14d48; }
.api-status > span.online { background: #338266; }
.api-status div { display: grid; gap: 4px; }
.api-status small { color: #87909c; }
.primary { margin-top: 18px; min-height: 36px; padding: 0 12px; border: 1px solid var(--settings-accent); border-radius: 5px; color: white; background: var(--settings-accent); display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.update-row progress { display: block; width: min(320px, 100%); height: 5px; margin-top: 7px; accent-color: #36856d; }
.update-row .primary { flex: 0 0 auto; margin-top: 0; }
.update-error { color: #a53e36; font-size: 12px; overflow-wrap: anywhere; }
.danger-zone { min-height: 82px; padding: 14px 0; border-top: 1px solid #efcecd; border-bottom: 1px solid #efcecd; background: #fffafa; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.danger-zone div { display: grid; gap: 5px; }
.danger-zone small { color: #8f7371; }
.danger-zone button { height: 34px; border: 0; border-radius: 5px; padding: 0 11px; color: #a33f3c; background: #f5dfde; display: inline-flex; align-items: center; gap: 6px; }
.number-field { display: inline-flex; align-items: center; gap: 6px; color: #667282; font-size: 12px; }
.number-field input { width: 64px; height: 32px; border: 1px solid #cbd3dd; border-radius: 5px; padding: 0 8px; color: #303640; }
.number-field select { min-width: 82px; height: 32px; border: 1px solid #cbd3dd; border-radius: 5px; padding: 0 7px; color: #303640; background: #fff; }
.number-field input:focus-visible, .number-field select:focus-visible { outline: 2px solid #7da2ee; outline-offset: 1px; }
.settings-page :deep(main input:not([type="checkbox"]):not([type="range"])),
.settings-page :deep(main select),
.settings-page :deep(main textarea) { box-sizing: border-box; border-color: var(--settings-field-border); border-radius: 5px; color: var(--settings-text); font-family: inherit; }
.settings-page :deep(main input:not([type="checkbox"]):not([type="range"]):focus-visible),
.settings-page :deep(main select:focus-visible),
.settings-page :deep(main textarea:focus-visible) { outline: 2px solid #7da2ee; outline-offset: 1px; }
.settings-page :deep(main .primary),
.settings-page :deep(main .secondary),
.settings-page :deep(.account-content .danger-button),
.settings-page :deep(.account-content .account-button) { min-height: 36px; border-radius: 5px; font-size: 12px; }
.settings-page :deep(main .primary) { border: 1px solid var(--settings-accent); background: var(--settings-accent); }
.settings-page :deep(main .feedback) { margin: 12px 0; padding: 9px 11px; border: 1px solid transparent; border-radius: 5px; line-height: 1.55; }
.settings-page :deep(main .feedback.error) { border-color: #f0d1cd; color: #923a34; background: #fff5f3; }
.settings-page :deep(main .feedback.success) { border-color: #cce2d5; color: #21664d; background: #f2f8f4; }
@media (max-width: 860px) {
  main { padding: 24px 24px; }
  .settings-body { grid-template-columns: 168px minmax(0, 1fr); }
}
</style>
