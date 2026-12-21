<script setup>
import { computed, ref } from 'vue'
import { Cloud, CloudOff, ExternalLink, HardDrive, LogIn, LogOut, Monitor, RefreshCw, ShieldCheck, X } from 'lucide-vue-next'
import { useCloudSettings } from '@/composables/useCloudSettings'
import CloudConflictPanel from './CloudConflictPanel.vue'
import CloudReminderPolicy from './CloudReminderPolicy.vue'
import CloudRecoveryPanel from './CloudRecoveryPanel.vue'
import { useCloudRecovery } from '@/composables/useCloudRecovery'

const api = window.bosstodo
const {
  state, serverUrl, error, notice, busy, devices, deviceProfileId,
  activeProfile, accountStatus, syncPhase, canSync, phaseLabel, syncSummary, syncHint, sync, login, logout, switchToLogin, requestDeletion,
  cancelDeletion, deletionStatuses, showDevices, revoke, exportAccount, cancelLogin, conflictPreview, showConflicts, resolveConflicts,
  reminderEditor, reminderLabel, showReminderSettings, saveReminderSettings, historyNotice
} = useCloudSettings()
const recovery = useCloudRecovery(state)
const syncConsent = ref(false)
const signedIn = computed(() => Boolean(activeProfile.value?.signedIn))

function timeLabel(value) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未同步'
}

function regionLabel(value) {
  return value === 'local-docker' ? '当前云端服务' : (value || '云端服务')
}
</script>

<template>
  <section class="cloud-settings" aria-label="云端同步">
    <header class="cloud-heading"><h2>云端同步</h2><span class="state-badge" :data-phase="syncPhase" :title="syncHint">{{ phaseLabel }}</span></header>
    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="historyNotice" class="feedback error history-notice" role="alert">{{ historyNotice }}</p>
    <button v-if="signedIn && (historyNotice || state?.sync?.recoveryRequired)" class="secondary" :disabled="busy" @click="recovery.open()">查看恢复差异</button>
    <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>
    <div class="library-row">
      <component :is="signedIn ? Cloud : HardDrive" :size="23" />
      <div class="library-label">
        <strong>{{ signedIn ? (activeProfile?.email || '当前账号') : '未登录' }}</strong>
        <span>{{ signedIn ? syncSummary : '登录后自动同步；当前电脑上的事项不会被删除' }}</span>
        <small>{{ signedIn ? (activeProfile?.serverUrl || '云端服务') : '尚未连接云端' }}</small>
      </div>
      <span v-if="signedIn" class="library-state">{{ accountStatus }}</span>
    </div>
    <dl v-if="signedIn" class="sync-details">
      <div><dt>云端空间</dt><dd>{{ regionLabel(activeProfile.region) }}</dd></div>
      <div><dt>同步状态</dt><dd><span>{{ syncSummary }}</span><small class="sync-hint">{{ syncHint }}</small></dd></div>
      <div><dt>最近同步</dt><dd>{{ timeLabel(state?.sync?.lastSyncedAt) }}</dd></div>
      <div v-if="state?.sync?.pending"><dt>待上传</dt><dd>{{ state.sync.pending }} 批修改</dd></div>
      <div><dt>提醒设备</dt><dd>{{ reminderLabel }} <button class="text-button" :disabled="busy" @click="showReminderSettings">更改</button></dd></div>
      <div v-if="state?.conflictCount"><dt>待处理冲突</dt><dd class="warning">{{ state.conflictCount }} 组，本地修改已保留</dd></div>
    </dl>
    <div v-if="signedIn" class="row-actions">
      <button v-if="canSync" class="secondary" :disabled="busy" @click="sync"><RefreshCw :size="16" />{{ syncPhase === 'error' ? '重试同步' : '立即同步' }}</button>
      <button v-if="signedIn && state?.conflictCount" class="secondary" :disabled="busy" @click="showConflicts">处理同步差异</button>
    </div>
    <CloudReminderPolicy v-if="reminderEditor && signedIn" :key="`${reminderEditor.profileId}:${reminderEditor.policy.version}`"
      :settings="reminderEditor" :current-device-id="activeProfile.deviceId" :busy="busy" :error="error"
      @close="reminderEditor = null" @refresh="showReminderSettings" @save="saveReminderSettings" />

    <div class="section-heading"><h2>{{ signedIn ? '当前账号' : '登录 BossTodo 账号' }}</h2><ShieldCheck :size="17" /></div>
    <div v-if="signedIn" class="account-actions">
      <p>当前只展示一个账号。切换账号不会混用任务、联系人或提醒。</p>
      <button v-if="activeProfile.signedIn" class="secondary" :disabled="busy" @click="showDevices(activeProfile.id)"><Monitor :size="16" />管理设备</button>
      <button v-if="activeProfile.signedIn" class="secondary" :disabled="busy" @click="exportAccount(activeProfile.id)"><HardDrive :size="16" />导出账号资料</button>
      <button v-if="activeProfile.signedIn" class="secondary" :disabled="busy" @click="switchToLogin(activeProfile.id)"><LogIn :size="16" />切换账号</button>
      <button class="secondary" :disabled="busy" @click="logout(activeProfile.id)"><LogOut :size="16" />退出登录</button>
      <details class="account-advanced">
        <summary>高级安全操作</summary>
        <p>注销会撤销所有设备访问，云端资料进入 30 天保留期。日常退出登录不会删除账号。</p>
        <button v-if="deletionStatuses[activeProfile.id]?.status === 'deletion_pending'" class="secondary" :disabled="busy" @click="cancelDeletion(activeProfile.id)">取消注销申请</button>
        <button v-else class="danger-button" :disabled="busy" @click="requestDeletion(activeProfile.id)">申请注销账号</button>
      </details>
    </div>
    <form v-if="!signedIn" class="login-form" @submit.prevent="login">
      <label for="cloud-service-url">云服务地址</label>
      <div class="login-fields">
        <input id="cloud-service-url" v-model="serverUrl" type="url" placeholder="https://sync.example.com/bosstodo 或 http://127.0.0.1:14318" :disabled="busy" required autocomplete="url" />
        <button class="primary" :disabled="busy || !serverUrl.trim() || !syncConsent"><LogIn :size="16" />登录并自动同步<ExternalLink :size="12" /></button>
      </div>
      <label class="consent-label"><input v-model="syncConsent" type="checkbox" :disabled="busy" />我同意将当前账号的任务、联系人和提醒同步到这个服务</label>
      <small class="service-url-hint">开发环境可使用本机地址（http://127.0.0.1）；正式云服务请使用 HTTPS，可带部署路径。</small>
      <button v-if="state?.loggingIn" type="button" class="text-button cancel-login" @click="cancelLogin">取消登录等待</button>
    </form>

    <section v-if="deviceProfileId" class="devices-section" aria-label="设备管理">
      <div class="section-heading"><h2>已授权设备</h2><button class="icon-button" title="收起设备" @click="deviceProfileId = null"><X :size="16" /></button></div>
      <div v-for="device in devices" :key="device.id" class="device-row">
        <Monitor :size="18" /><div><strong>{{ device.name }}</strong><small>{{ device.revoked_at ? '已撤销' : timeLabel(device.last_seen_at) }}</small></div>
        <button v-if="!device.revoked_at" class="text-button danger" :disabled="busy" @click="revoke(device)">撤销访问</button>
      </div>
      <p v-if="!devices.length" class="empty-devices"><CloudOff :size="16" />暂无授权设备</p>
    </section>

    <CloudConflictPanel v-if="conflictPreview" :key="conflictPreview.previewId" :preview="conflictPreview" :busy="busy" :error="error"
      @close="conflictPreview = null" @refresh="showConflicts" @resolve="resolveConflicts" />
    <CloudRecoveryPanel v-if="recovery.visible.value" :page="recovery.page.value" :busy="recovery.busy.value"
      :error="recovery.error.value" :validation="recovery.validation.value" :receipt="recovery.receipt.value"
      :can-back="recovery.offsets.value.length > 1"
      @close="recovery.close" @refresh="recovery.open(true)" @choose="recovery.choose" @validate="recovery.validate"
      @commit="recovery.commit"
      @next="recovery.navigate(recovery.page.value.nextOffset)"
      @back="recovery.navigate(recovery.offsets.value.at(-2), true)" />
  </section>
</template>

<style scoped>
.cloud-settings { color: #303640; font-size: 13px; letter-spacing: 0; }
.cloud-heading, .section-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.cloud-heading h2 { margin: 0; font-size: 16px; }
.state-badge { font-size: 12px; color: #627083; white-space: nowrap; }
.state-badge[data-phase="synced"] { color: #278062; }
.state-badge[data-phase="error"], .state-badge[data-phase="conflict"], .state-badge[data-phase="recovery"], .warning { color: #b34d3e; }
.library-row { display: flex; align-items: center; gap: 13px; padding: 25px 0 19px; border-bottom: 1px solid #e5e9ee; }
.library-row > svg { color: #3b72dc; flex-shrink: 0; }
.library-label, .profile-label { display: grid; gap: 5px; min-width: 0; flex: 1; overflow-wrap: anywhere; }
.library-label strong { font-size: 15px; font-weight: 600; }
.library-label span, .profile-label span, .profile-label small { color: #738094; font-size: 12px; }
.library-state { color: #627083; font-size: 12px; white-space: nowrap; }
.sync-details { display: grid; gap: 12px; margin: 19px 0; }
.sync-details > div { display: grid; grid-template-columns: 85px minmax(0, 1fr); gap: 12px; }
dt { color: #758092; } dd { margin: 0; overflow-wrap: anywhere; }
.sync-details dd { display: grid; gap: 3px; }
.sync-hint { color: #788395; font-size: 12px; line-height: 1.5; }
.row-actions, .login-fields, .profile-actions, .account-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.account-actions { margin: 0 0 20px; }
.account-actions p { flex-basis: 100%; margin: 0 0 4px; color: #788395; font-size: 12px; line-height: 1.6; }
.section-heading { margin: 30px 0 15px; }
.section-heading h2 { font-size: 14px; font-weight: 650; margin: 0; }
.section-heading > svg { color: #3d846b; }
.login-form { display: grid; gap: 9px; }
.login-form > label { color: #687486; font-size: 12px; }
.consent-label { display: flex; align-items: flex-start; gap: 8px; color: #687486; font-size: 12px; line-height: 1.6; }
.consent-label input { margin: 3px 0 0; accent-color: #376fe8; flex-shrink: 0; }
.service-url-hint { color: #788395; font-size: 12px; line-height: 1.5; }
.login-fields { flex-wrap: wrap; }
.login-fields input { flex: 1; min-width: 180px; height: 36px; padding: 0 10px; border: 1px solid #d6dde6; border-radius: 5px; font: inherit; color: inherit; }
.primary, .secondary { min-height: 34px; padding: 7px 11px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: inherit; border: 1px solid transparent; border-radius: 5px; cursor: pointer; white-space: nowrap; }
.primary { background: #376fe8; color: #fff; }
.secondary { background: #fff; border-color: #d6dde6; color: #536075; }
.text-button, .icon-button { border: 0; background: transparent; color: #376ac4; font: inherit; cursor: pointer; }
.text-button { padding: 5px 0; font-size: 12px; }
.icon-button { width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: #748196; border-radius: 5px; }
.icon-button:hover { background: #eef3fa; color: #3569cf; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
.cancel-login { justify-self: start; }
.profile-list { margin-top: 20px; }
.profile-row { display: flex; align-items: center; gap: 12px; padding: 16px 0; border-top: 1px solid #e5e9ee; }
.profile-actions { flex-wrap: wrap; justify-content: flex-end; flex-shrink: 0; }
.feedback { margin: 14px 0; padding: 10px 12px; font-size: 12px; line-height: 1.6; border-radius: 5px; overflow-wrap: anywhere; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
.device-row { display: flex; align-items: center; gap: 12px; padding: 13px 0; border-top: 1px solid #e5e9ee; }
.device-row > svg { color: #748196; }
.device-row > div { flex: 1; display: grid; gap: 5px; }
.device-row small, .empty-devices { color: #788395; font-size: 12px; }
.danger { color: #a7473f; }
.danger-button { min-height: 30px; padding: 6px 9px; border: 1px solid #e4b8b2; border-radius: 5px; background: #fff8f6; color: #a7473f; font: inherit; cursor: pointer; }
.danger-button:hover { background: #ffefec; }
.account-advanced { flex-basis: 100%; margin-top: 7px; padding-top: 13px; border-top: 1px solid #edf0f3; }
.account-advanced summary { color: #788395; font-size: 12px; cursor: pointer; }
.account-advanced p { max-width: 470px; margin: 10px 0; color: #8b7371; font-size: 12px; line-height: 1.6; }
.account-advanced .danger-button, .account-advanced .secondary { margin-right: 7px; }
.empty-devices { display: flex; align-items: center; gap: 8px; }
@media (max-width: 800px) {
  .profile-row { align-items: flex-start; flex-direction: column; }
  .profile-actions { align-self: flex-end; }
}
</style>
