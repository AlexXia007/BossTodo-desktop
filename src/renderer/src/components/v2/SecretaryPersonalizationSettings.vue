<template>
  <section class="personalization-settings" aria-label="秘书个性化">
    <header class="heading">
      <div>
        <h1>秘书个性化</h1>
      </div>
      <Sparkles :size="19" />
    </header>
    <form class="address-form" @submit.prevent="saveAddress">
      <label for="user-address">界面显示名称 <small>本机界面</small></label>
      <div><input id="user-address" v-model="draftAddress" maxlength="24" placeholder="老板" :disabled="!addressProfile || savingAddress" />
        <button class="primary" type="submit" :disabled="!addressProfile || savingAddress || draftAddress === userAddress"><Save :size="15" />保存显示名称</button>
      </div>
      <small>用于任务负责人等界面文字，例如“我”。只保存在本机，不影响秘书对你的称呼。</small>
      <small v-if="addressError || addressNotice" role="status">{{ addressError || addressNotice }}</small>
    </form>
    <div class="address-form secretary-address">
      <label for="secretary-address">秘书如何称呼你 <small>随账号同步</small></label>
      <div><input id="secretary-address" v-model="fields.preferredName" maxlength="24" placeholder="例如：夏总、老板" :disabled="loading || saving || savingName" aria-describedby="secretary-address-help" />
        <button class="primary" type="button" :disabled="loading || saving || savingName" @click="saveSecretaryName"><Save :size="15" />{{ savingName ? '保存中' : '保存秘书称呼' }}</button>
      </div>
      <small id="secretary-address-help">用于秘书对话中的称呼。留空时由秘书自然称呼；不改变界面显示名称。</small>
    </div>
    <p class="cloud-hint">保存并同步后，已连接的秘书办理事项时会收到你的最新偏好。</p>
    <aside class="preference-guide" aria-label="个性化使用说明">
      <h2>怎样让秘书记住？</h2>
      <p>想长期记住，就说“请记住：……”或“以后都……”。不需要固定口令；明确的长期习惯由秘书判断是否保存，说“仅本次，不要记住”就不会保存。</p>
      <details>
        <summary>查看示例和适用规则</summary>
        <p>例如：“请记住：以后会议提前 10 分钟和 2 分钟提醒。”“以后回复先说时间，再说事情。”保存成功后，秘书会简短告知，你也能在下面三栏查看或修改。</p>
        <p>一次性任务、敏感资料不会自动记忆；替换已有习惯时会先核对。你本次明确的要求优先于长期习惯，长期习惯优先于秘书的默认做法。</p>
        <p>“只问关键问题”“提醒先说时间”可以正常应用；权限、必要确认和结果核验始终保留。信息有歧义时，秘书仍会问清关键问题。</p>
        <p>需登录同一账号、完成同步，并允许秘书读取记忆。没有连接 BossTodo 的普通聊天，是否自动加载取决于所用 Agent。</p>
      </details>
    </aside>
    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>
    <form class="personalization-form" @submit.prevent="save">
      <label>
        <span>个人基本信息 <small>建议填写姓名、职业、公司和所在城市</small></span>
        <textarea v-model="fields.personalInfo" maxlength="1200" rows="5" :disabled="loading || saving" placeholder="例如：我叫……，目前负责……，所在公司是……。" />
        <em>{{ fields.personalInfo.length }} / 1200</em>
      </label>
      <label>
        <span>安排习惯 <small>例如时间记录、提醒提前量和工作时段</small></span>
        <textarea v-model="fields.schedulingHabits" maxlength="1600" rows="6" :disabled="loading || saving" placeholder="例如：重要会议提前一天和出发前提醒；委派事项要安排验收跟进。" />
        <em>{{ fields.schedulingHabits.length }} / 1600</em>
      </label>
      <label>
        <span>助手设置 <small>例如助手自称、表达方式和你对秘书的要求</small></span>
        <textarea v-model="fields.assistantSettings" maxlength="1600" rows="6" :disabled="loading || saving" placeholder="例如：只问关键问题，提醒时先说时间。" />
        <em>{{ fields.assistantSettings.length }} / 1600</em>
      </label>
      <div class="form-footer">
        <span class="sync-hint" :data-state="syncState">{{ syncLabel }}</span>
        <button class="primary" type="submit" :disabled="loading || saving || savingName"><Save :size="15" />{{ saving ? '保存中' : '保存个性化' }}</button>
      </div>
    </form>
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { addressError, addressProfile, userAddress } from '@/composables/userAddress'
import { Save, Sparkles } from 'lucide-vue-next'

const api = window.bosstodo
const draftAddress = ref(userAddress.value)
const savingAddress = ref(false)
const addressNotice = ref('')
watch([addressProfile, userAddress], () => {
  draftAddress.value = userAddress.value
})
watch(addressProfile, () => { addressNotice.value = '' })
async function saveAddress() {
  const id = addressProfile.value
  if (!id || savingAddress.value) return
  savingAddress.value = true
  try {
    const saved = await api.cloud.saveUserAddress(id, draftAddress.value)
    if (id === addressProfile.value) {
      userAddress.value = saved
      draftAddress.value = saved
      addressNotice.value = '界面显示名称已保存'
    }
  } catch (cause) {
    if (id === addressProfile.value) addressNotice.value = messageOf(cause)
  } finally { savingAddress.value = false }
}
const fields = reactive({ preferredName: '', personalInfo: '', schedulingHabits: '', assistantSettings: '' })
const loading = ref(true)
const saving = ref(false)
const savingName = ref(false)
const error = ref('')
const notice = ref('')
const syncState = ref('local')
const syncLabel = computed(() => ({ synced: '已保存并同步到云端', pending: '已保存到本机，联网后自动同步', conflict: '云端有更新，请重新读取后再保存', local: '仅保存在本机账号资料中' }[syncState.value] || '尚未读取'))

function messageOf(cause) {
  const message = (cause?.message || '').replace(/^Error invoking remote method '[^']+': /, '').replace(/^(?:(?:Error|SyncError):\s*)+/, '')
  return /[\u4e00-\u9fff]/.test(message) ? message : '操作未完成，请稍后重试。已有内容已保留。'
}
async function refresh() {
  loading.value = true; error.value = ''
  try {
    const result = await api.cloud.personalization()
    Object.assign(fields, result?.fields || {})
    syncState.value = result?.syncState || (result?.pending ? 'pending' : 'local')
    if (syncState.value === 'conflict') error.value = '云端已经有另一台设备的新版本，本机内容没有覆盖云端。请重新读取后再修改。'
  } catch (cause) { error.value = messageOf(cause) } finally { loading.value = false }
}
async function save() {
  if (loading.value || saving.value || savingName.value) return
  saving.value = true; error.value = ''; notice.value = ''
  try {
    const result = await api.cloud.savePersonalization({ ...fields })
    syncState.value = result?.syncState || 'pending'
    notice.value = syncState.value === 'synced' ? '秘书个性化已保存，并已同步到云端。' : '秘书个性化已保存在本机，联网后会自动同步。'
  } catch (cause) { error.value = messageOf(cause) } finally { saving.value = false }
}
async function saveSecretaryName() {
  if (loading.value || saving.value || savingName.value) return
  savingName.value = true; error.value = ''; notice.value = ''
  try {
    const current = await api.cloud.personalization()
    if (current.syncState === 'conflict') throw new Error('云端资料有更新，请先处理同步差异后再保存称呼。')
    const result = await api.cloud.savePersonalization({ ...current.fields, preferredName: fields.preferredName })
    fields.preferredName = result.fields.preferredName
    syncState.value = result.syncState || 'pending'
    notice.value = syncState.value === 'synced' ? '秘书称呼已保存并同步。' : '秘书称呼已保存在本机，联网后会自动同步。'
  } catch (cause) { error.value = messageOf(cause) } finally { savingName.value = false }
}
onMounted(refresh)
</script>

<style scoped>
.personalization-settings { max-width: 680px; color: #303640; font-size: 13px; letter-spacing: 0; }
.heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.heading h1 { margin: 0; font-size: 22px; }
.cloud-hint { margin: 18px 0; color: #727e8d; font-size: 12px; line-height: 1.6; }
.preference-guide { margin: 0 0 22px; padding: 14px 16px; border: 1px solid #e1e8f3; border-radius: 9px; background: #f7f9fd; color: #58667b; font-size: 12px; line-height: 1.7; }
.preference-guide h2 { margin: 0 0 7px; color: #34445d; font-size: 13px; font-weight: 650; }
.preference-guide p { margin: 6px 0; overflow-wrap: anywhere; }
.preference-guide details { margin-top: 10px; padding-top: 10px; border-top: 1px solid #e1e8f3; }
.preference-guide summary { color: #3764b2; cursor: pointer; }
.preference-guide summary:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; border-radius: 2px; }
.address-form { display: grid; gap: 7px; margin-top: 20px; padding-bottom: 18px; border-bottom: 1px solid #e4e8ed; }
.address-form label { font-weight: 650; }
.address-form small { color: #788395; font-weight: 400; }
.address-form label small { margin-left: 6px; }
.address-form div { display: flex; gap: 8px; align-items: center; }
.address-form input { min-width: 0; width: 16em; height: 34px; padding: 0 9px; border: 1px solid #d6dde6; border-radius: 5px; font: inherit; }
.address-form input:focus { border-color: #7a9eea; outline: 2px solid rgba(122, 158, 234, .18); }
.address-form > small { line-height: 1.6; }
.secretary-address { margin-top: 16px; }
.address-form button { flex-shrink: 0; }
.heading > svg { color: #376fe8; margin-top: 3px; }
.personalization-form { display: grid; gap: 20px; }
.personalization-form label { display: grid; gap: 7px; }
.personalization-form label > span { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; color: #566276; font-weight: 650; }
.personalization-form label > span small { color: #8a94a1; font-size: 11px; font-weight: 400; }
textarea { width: 100%; box-sizing: border-box; resize: vertical; min-height: 108px; padding: 10px 11px; border: 1px solid #d6dde6; border-radius: 6px; color: #303640; background: #fff; font: inherit; line-height: 1.65; }
textarea:focus { border-color: #7a9eea; outline: 2px solid rgba(122, 158, 234, .18); }
textarea:disabled { background: #f6f8fa; }
em { justify-self: end; color: #8a94a1; font-size: 11px; font-style: normal; }
.form-footer { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding-top: 4px; }
.sync-hint { color: #788395; font-size: 12px; }
.sync-hint[data-state="synced"] { color: #278062; }
.sync-hint[data-state="conflict"] { color: #b34d3e; }
.primary { min-height: 34px; padding: 7px 12px; display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: 5px; color: #fff; background: #376fe8; font: inherit; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
.feedback { margin: 14px 0; padding: 10px 12px; border-radius: 5px; font-size: 12px; line-height: 1.6; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
@media (max-width: 620px) { .personalization-form label > span { display: grid; gap: 4px; } .form-footer { align-items: flex-start; flex-direction: column; } }
</style>
