<script setup>
import { computed, onMounted, ref } from 'vue'
import { KeyRound, LogIn, LogOut, Mail, Phone, Save, ShieldCheck, UserRound } from 'lucide-vue-next'

const props = defineProps({
  initialSection: { type: String, default: 'profile' }
})

const api = window.bosstodo
const state = ref(null)
const profile = ref(null)
const displayName = ref('')
const email = ref('')
const originalEmail = ref('')
const emailPassword = ref('')
const phone = ref('')
const username = ref('')
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')

const activeProfile = computed(() => state.value?.profiles?.find((item) => item.id === state.value?.activeId) || null)
const signedIn = computed(() => Boolean(activeProfile.value?.signedIn))
const accountLabel = computed(() => signedIn.value
  ? (profile.value?.email || activeProfile.value?.email || activeProfile.value?.username || '当前账号')
  : '未登录')
const phoneLabel = computed(() => signedIn.value ? (profile.value?.phone || activeProfile.value?.phone || '未绑定') : '未绑定')
const emailLabel = computed(() => signedIn.value ? (profile.value?.email || activeProfile.value?.email || '未绑定') : '未绑定')

function messageOf(cause) {
  const message = (cause?.message || '').replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^(?:(?:Error|SyncError):\s*)+/, '')
  return /[\u4e00-\u9fff]/.test(message) ? message : '操作未完成，请稍后重试。本地资料已保留。'
}

async function refresh() {
  state.value = await api.cloud.state()
  const cached = activeProfile.value
  const connected = Boolean(cached?.signedIn)
  // Cached account metadata remains available to the sync layer, but a signed
  // out account must not look like an active identity in the settings UI.
  profile.value = connected && cached ? { ...cached } : null
  displayName.value = connected ? (cached?.displayName || '') : ''
  email.value = connected ? (cached?.email || '') : ''
  originalEmail.value = email.value
  phone.value = connected ? (cached?.phone || '') : ''
  username.value = connected ? (cached?.username || '') : ''
  if (connected) {
    try {
      profile.value = await api.cloud.accountProfile()
      displayName.value = profile.value?.displayName || ''
      email.value = profile.value?.email || ''
      originalEmail.value = email.value
      phone.value = profile.value?.phone || ''
      username.value = profile.value?.username || ''
    } catch (cause) {
      error.value = messageOf(cause)
    }
  }
}

async function saveProfile() {
  if (!signedIn.value || saving.value) return
  const nextEmail = email.value.trim()
  const emailChanged = nextEmail !== originalEmail.value
  if (emailChanged && !emailPassword.value) {
    error.value = '修改登录邮箱前，请填写当前密码进行确认。'
    return
  }
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    profile.value = await api.cloud.updateAccountProfile({
      displayName: displayName.value.trim(), email: nextEmail, phone: phone.value.trim(),
      ...(emailChanged ? { currentPassword: emailPassword.value } : {})
    })
    displayName.value = profile.value?.displayName || ''
    email.value = profile.value?.email || ''
    originalEmail.value = email.value
    emailPassword.value = ''
    phone.value = profile.value?.phone || ''
    notice.value = emailChanged ? '资料已保存；邮箱变更后需要重新验证。' : '个人资料已保存。'
  } catch (cause) {
    error.value = messageOf(cause)
  } finally {
    saving.value = false
  }
}

async function savePassword() {
  if (!signedIn.value || saving.value) return
  if (!currentPassword.value || !newPassword.value || !confirmPassword.value) {
    error.value = '请完整填写当前密码、新密码和确认密码。'
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    error.value = '两次输入的新密码不一致。'
    return
  }
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await api.cloud.updatePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
      confirmation: confirmPassword.value
    })
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    notice.value = '密码已修改，请使用新密码登录其他设备。'
  } catch (cause) {
    error.value = messageOf(cause)
  } finally {
    saving.value = false
  }
}

async function logout() {
  if (!activeProfile.value || loading.value) return
  if (!window.confirm('退出当前账号？本地任务、联系人和提醒不会删除。')) return
  loading.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await api.cloud.logout(activeProfile.value.id)
    notice.value = result?.cloudRevoked
      ? '已退出当前账号，本地任务仍保留。'
      : '已清除本机登录状态，本地任务仍保留。'
    await refresh()
  } catch (cause) {
    error.value = messageOf(cause)
  } finally {
    loading.value = false
  }
}

onMounted(() => refresh().catch((cause) => { error.value = messageOf(cause) }))
</script>

<template>
  <section class="account-settings" aria-label="账号设置">
    <header class="account-heading">
      <div>
        <h2>{{ props.initialSection === 'security' ? '登录与安全' : '个人资料' }}</h2>
        <p>{{ props.initialSection === 'security' ? '密码由身份服务校验，BossTodo 不保存密码。' : '修改后的资料会随当前账号同步到其他设备。' }}</p>
      </div>
      <ShieldCheck :size="19" />
    </header>

    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>

    <div v-if="signedIn" class="identity-card">
      <div class="identity-icon"><UserRound :size="21" /></div>
      <div class="identity-copy">
        <strong>{{ accountLabel }}</strong>
        
      </div>
      <span class="identity-state" :class="{ offline: !signedIn }">{{ signedIn ? '已登录' : '未登录' }}</span>
    </div>

    <section v-if="signedIn && props.initialSection !== 'security'" class="settings-section" aria-labelledby="profile-title">
      <div class="section-title"><h2 id="profile-title">账号资料</h2><small>昵称会显示在账号和协作相关界面</small></div>
      <form class="profile-form" @submit.prevent="saveProfile">
        <label>
          <span>昵称</span>
          <input v-model="displayName" type="text" maxlength="120" placeholder="设置一个昵称" :disabled="!signedIn || saving" />
        </label>
        <label>
          <span>登录邮箱</span>
          <input v-model="email" type="email" maxlength="254" placeholder="name@example.com" :disabled="!signedIn || saving" />
        </label>
        <label v-if="email.trim() !== originalEmail">
          <span>当前密码</span>
          <input v-model="emailPassword" type="password" autocomplete="current-password" placeholder="修改邮箱时需要确认" :disabled="!signedIn || saving" />
        </label>
        <label>
          <span>手机号</span>
          <input v-model="phone" type="tel" maxlength="32" placeholder="可选" :disabled="!signedIn || saving" />
        </label>
        <label>
          <span>登录账号</span>
          <input :value="username || '未设置'" type="text" disabled />
          <small class="field-hint">登录账号暂不支持直接修改</small>
        </label>
        <button class="primary" type="submit" :disabled="!signedIn || saving"><Save :size="15" />{{ saving ? '保存中' : '保存资料' }}</button>
      </form>
    </section>

    <section v-else-if="signedIn" class="settings-section" aria-labelledby="security-title">
      <div class="section-title"><h2 id="security-title">账号身份</h2><small>当前登录账号和绑定信息</small></div>
      <dl class="account-fields">
        <div><dt><UserRound :size="15" />登录账号</dt><dd>{{ username || '未设置' }}<small>登录账号暂不支持直接修改</small></dd></div>
        <div><dt><Mail :size="15" />登录邮箱</dt><dd>{{ emailLabel }}<small>{{ profile?.emailVerifiedAt ? '已验证' : '请完成邮箱验证' }}</small></dd></div>
        <div><dt><Phone :size="15" />绑定手机号</dt><dd>{{ phoneLabel }}<small>可在“个人资料”中修改</small></dd></div>
      </dl>
      <form class="password-form" @submit.prevent="savePassword">
        <div class="section-title"><h2>修改密码</h2><small>至少 8 位；不会保存到 BossTodo 业务库</small></div>
        <label><span>当前密码</span><input v-model="currentPassword" type="password" autocomplete="current-password" :disabled="!signedIn || saving" /></label>
        <label><span>新密码</span><input v-model="newPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" :disabled="!signedIn || saving" /></label>
        <label><span>确认新密码</span><input v-model="confirmPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" :disabled="!signedIn || saving" /></label>
        <button class="primary" type="submit" :disabled="!signedIn || saving"><KeyRound :size="15" />{{ saving ? '保存中' : '修改密码' }}</button>
      </form>
      <div class="security-actions">
        <button class="secondary danger" type="button" :disabled="!activeProfile || loading" @click="logout"><LogOut :size="16" />退出当前账号</button>
      </div>
      <p v-if="!signedIn && activeProfile" class="stale-hint">账号登录状态已失效，但本地任务仍保留。请先退出当前状态，再重新登录。</p>
    </section>
    <section v-else class="signed-out-panel" aria-labelledby="signed-out-title">
      <div class="signed-out-icon"><UserRound :size="22" /></div>
      <div>
        <h2 id="signed-out-title">尚未登录</h2>
        <p>登录后才能管理个人资料、密码和云端同步。当前电脑上的事项不会被删除。</p>
      </div>
      <button class="primary" type="button" @click="api.windows.showSettings({ tab: 'account', section: 'sync' })"><LogIn :size="15" />登录并同步</button>
    </section>
  </section>
</template>

<style scoped>
.account-settings { max-width: 610px; color: #303640; font-size: 13px; letter-spacing: 0; }
.account-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.account-heading h2 { margin: 0; font-size: 16px; }
.account-heading p { margin: 7px 0 26px; color: #858e9a; font-size: 12px; line-height: 1.6; }
.account-heading > svg { color: #3d846b; margin-top: 3px; }
.identity-card { display: flex; align-items: center; gap: 12px; min-height: 70px; padding: 14px 0; border-top: 1px solid #e1e6ed; border-bottom: 1px solid #e1e6ed; }
.identity-icon { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 50%; color: #376fe8; background: #eaf0ff; }
.identity-copy { display: grid; gap: 5px; min-width: 0; flex: 1; }
.identity-copy strong { overflow-wrap: anywhere; font-size: 15px; }
.identity-copy span, .identity-state, .section-title small, .account-fields small, .stale-hint { color: #7d8795; font-size: 12px; }
.identity-state { color: #278062; white-space: nowrap; }
.identity-state.offline { color: #b34d3e; }
.settings-section { margin-top: 29px; padding-top: 20px; border-top: 1px solid #e5e9ee; }
.section-title { display: grid; gap: 5px; margin-bottom: 15px; }
.section-title h2 { margin: 0; font-size: 14px; font-weight: 650; }
.profile-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 10px; }
.profile-form label { display: grid; gap: 7px; flex: 1; }
.profile-form label > span, dt { color: #758092; font-size: 12px; }
.profile-form input { width: 100%; height: 35px; box-sizing: border-box; padding: 0 10px; border: 1px solid #d6dde6; border-radius: 5px; color: #303640; font: inherit; }
.profile-form .primary { grid-column: 1 / -1; justify-self: start; }
.field-hint { color: #8a94a1; font-size: 11px; }
.account-fields { display: grid; gap: 0; margin: 0; }
.account-fields > div { display: grid; grid-template-columns: 125px minmax(0, 1fr); gap: 12px; align-items: center; min-height: 52px; border-bottom: 1px solid #edf0f3; }
.account-fields dt { display: flex; align-items: center; gap: 7px; }
.account-fields dt svg { color: #748196; }
.account-fields dd { display: grid; gap: 4px; margin: 0; overflow-wrap: anywhere; }
.security-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 17px; }
.password-form { display: grid; gap: 12px; margin-top: 25px; padding-top: 20px; border-top: 1px solid #e5e9ee; }
.password-form .section-title { margin-bottom: 0; }
.password-form label { display: grid; gap: 7px; }
.password-form label > span { color: #758092; font-size: 12px; }
.password-form input { width: min(360px, 100%); height: 35px; box-sizing: border-box; padding: 0 10px; border: 1px solid #d6dde6; border-radius: 5px; color: #303640; font: inherit; }
.password-form .primary { justify-self: start; }
.primary, .secondary { min-height: 34px; padding: 7px 11px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid transparent; border-radius: 5px; font: inherit; cursor: pointer; }
.primary { color: #fff; background: #376fe8; }
.secondary { color: #536075; border-color: #d6dde6; background: #fff; }
.secondary.danger { color: #a7473f; border-color: #e4b8b2; background: #fff8f6; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
.feedback { margin: 14px 0; padding: 10px 12px; border-radius: 5px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
.stale-hint { margin: 12px 0 0; line-height: 1.6; }
.signed-out-panel { display: grid; gap: 13px; margin-top: 29px; padding: 20px 0; border-top: 1px solid #e1e6ed; border-bottom: 1px solid #e1e6ed; }
.signed-out-icon { width: 42px; height: 42px; display: grid; place-items: center; border-radius: 50%; color: #788395; background: #eef1f5; }
.signed-out-panel h2 { margin: 0; font-size: 15px; }
.signed-out-panel p { margin: 6px 0 0; color: #788395; font-size: 12px; line-height: 1.7; }
.signed-out-panel .primary { justify-self: start; }
@media (max-width: 620px) { .profile-form { grid-template-columns: 1fr; } .profile-form .primary { grid-column: auto; } .account-fields > div { grid-template-columns: 110px minmax(0, 1fr); } }
</style>
