<script setup>
import { ExternalLink, LogIn, ShieldCheck } from 'lucide-vue-next'
import { useCloudSettings } from '@/composables/useCloudSettings'

defineProps({ reason: { type: String, default: 'first_login' } })
const { state, serverUrl, developmentHelp, busy, error, login, cancelLogin } = useCloudSettings()
</script>

<template>
  <form class="account-sign-in" @submit.prevent="login">
    <ShieldCheck class="account-mark" :size="32" />
    <h1>{{ reason === 'first_login' ? '登录 BossTodo' : '重新登录' }}</h1>
    <p>{{ reason === 'first_login' ? '事项与联系人保存在你的账号中。' : '本机资料已保留，登录原账号后继续。' }}</p>
    <label for="account-service-url">云服务地址</label>
    <input id="account-service-url" v-model="serverUrl" type="url" :placeholder="state?.defaultServerUrl || 'https://ai.zhongcaowa.cn/bosstodo'" autocomplete="url" required :disabled="busy" />
    <p class="service-address-hint">{{ developmentHelp }}</p>
    <label class="consent"><input type="checkbox" required :disabled="busy" />我同意将本机事项、联系人和提醒同步至此服务</label>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button class="login-button" :disabled="busy || !serverUrl.trim()"><LogIn :size="16" />{{ busy ? '等待登录' : '登录并自动同步' }}<ExternalLink :size="13" /></button>
    <button v-if="state?.loggingIn" class="cancel" type="button" @click="cancelLogin">取消登录</button>
  </form>
</template>

<style scoped>
.account-sign-in { display: grid; gap: 14px; font-size: 14px; }
.account-mark { color: #348268; margin-bottom: 4px; }
h1 { font-size: 24px; line-height: 1.4; margin: 0; font-weight: 650; }
p { margin: 0 0 16px; color: #687486; line-height: 1.7; overflow-wrap: anywhere; }
.service-address-hint { margin: -7px 0 2px; font-size: 12px; }
label { font-size: 13px; color: #536075; }
input[type=url] { width: 100%; height: 40px; padding: 0 12px; border: 1px solid #d6dde6; border-radius: 5px; background: #fff; color: #303640; font: inherit; }
.consent { display: flex; align-items: flex-start; gap: 8px; line-height: 1.6; margin: 6px 0; }
.consent input { margin: 4px 0 0; accent-color: #376fe8; flex-shrink: 0; }
.login-button { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 8px 16px; border: 0; border-radius: 5px; background: #376fe8; color: white; font: inherit; cursor: pointer; }
.login-button:disabled { opacity: .55; cursor: default; }
.cancel { border: 0; background: transparent; color: #687486; font: inherit; cursor: pointer; }
.error { color: #a53e36; margin: 0; }
button:focus-visible, input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
</style>
