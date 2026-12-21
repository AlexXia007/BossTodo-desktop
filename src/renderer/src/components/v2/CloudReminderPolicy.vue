<script setup>
import { computed, shallowRef } from 'vue'
import { Bell, RefreshCw, Save, X } from 'lucide-vue-next'

const props = defineProps({
  settings: { type: Object, required: true },
  currentDeviceId: { type: String, required: true },
  busy: Boolean,
  error: { type: String, default: '' }
})
const emit = defineEmits(['save', 'refresh', 'close'])
const mode = shallowRef(props.settings.policy.mode)
const deviceId = shallowRef(props.settings.policy.deviceId || props.currentDeviceId)
const availableDevices = computed(() => props.settings.devices.filter((device) => !device.revoked_at))
const canSave = computed(() => !props.busy && (mode.value === 'all'
  || availableDevices.value.some((device) => device.id === deviceId.value))
  && (mode.value !== props.settings.policy.mode || (mode.value === 'single' && deviceId.value !== props.settings.policy.deviceId)))
function save() {
  if (canSave.value) emit('save', {
    mode: mode.value, deviceId: mode.value === 'single' ? deviceId.value : null,
    expectedVersion: props.settings.policy.version
  })
}
</script>

<template>
  <section class="reminder-policy" aria-label="提醒设备设置">
    <header><h2><Bell :size="17" />提醒设备</h2><button class="icon" title="收起提醒设备" :disabled="busy" @click="emit('close')"><X :size="17" /></button></header>
    <fieldset :disabled="busy">
      <legend class="sr-only">提醒方式</legend>
      <label><input v-model="mode" type="radio" name="reminder-mode" value="single" />指定一台设备</label>
      <label><input v-model="mode" type="radio" name="reminder-mode" value="all" />所有设备</label>
    </fieldset>
    <label v-if="mode === 'single'" class="device-select">提醒用哪台电脑
      <select v-model="deviceId" aria-label="提醒用哪台电脑" :disabled="busy">
        <option v-if="!availableDevices.some((device) => device.id === deviceId)" :value="deviceId" disabled>原设备不可用，请重新选择</option>
        <option v-for="device in availableDevices" :key="device.id" :value="device.id">{{ device.name }}{{ device.id === currentDeviceId ? '（这台电脑）' : '' }}</option>
      </select>
    </label>
    <p class="policy-note">指定设备需保持程序运行。断网或暂停同步的设备沿用上次设置，期间可能重复提醒。</p>
    <p v-if="error" class="policy-error" role="alert">{{ error }}</p>
    <footer><button class="secondary" :disabled="busy" @click="emit('refresh')"><RefreshCw :size="14" />刷新设备</button><button class="primary" :disabled="!canSave" @click="save"><Save :size="14" />保存设置</button></footer>
  </section>
</template>

<style scoped>
.reminder-policy { margin-top: 23px; padding: 19px 0; border-top: 1px solid #e5e9ee; border-bottom: 1px solid #e5e9ee; color: #303640; font-size: 13px; letter-spacing: 0; }
header,h2,footer { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; margin-bottom: 17px; }
h2 { font-size: 14px; margin: 0; }
h2 svg { color: #376fe8; }
fieldset { display: flex; flex-wrap: wrap; gap: 12px 25px; padding: 0; margin: 0; border: 0; }
fieldset label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
input { margin: 0; accent-color: #376fe8; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.device-select { display: grid; gap: 9px; margin-top: 18px; color: #687486; }
select { width: 100%; min-width: 0; height: 36px; border: 1px solid #d6dde6; padding: 0 9px; border-radius: 5px; font: inherit; color: #303640; background: #fff; }
.policy-note { margin: 15px 0; color: #758092; font-size: 12px; line-height: 1.7; }
.policy-error { padding: 10px 12px; color: #a53e36; background: #fff0ed; border-radius: 5px; line-height: 1.6; }
footer { justify-content: flex-end; flex-wrap: wrap; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid transparent; border-radius: 5px; padding: 7px 11px; font: inherit; min-height: 34px; cursor: pointer; }
.primary { background: #376fe8; color: #fff; }
.secondary { background: #fff; color: #536075; border-color: #d6dde6; }
.icon { padding: 0; width: 30px; height: 30px; min-height: 30px; color: #748196; background: transparent; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible,select:focus-visible,input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
</style>
