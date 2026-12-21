<script setup>
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { ArrowLeft, ArrowRight, RefreshCw, ShieldCheck, X } from 'lucide-vue-next'
import CloudRecoveryItem from './CloudRecoveryItem.vue'

defineProps({ page: Object, busy: Boolean, error: String, validation: Object, receipt: Object, canBack: Boolean })
const emit = defineEmits(['close', 'refresh', 'next', 'back', 'choose', 'validate', 'commit'])
const dialog = shallowRef(null)
let previousFocus
onMounted(() => { previousFocus = document.activeElement; dialog.value?.focus() })
onBeforeUnmount(() => { if (previousFocus?.isConnected) previousFocus.focus() })
function keyboard(event) {
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); return }
  if (event.key !== 'Tab') return
  const controls = [...dialog.value.querySelectorAll('button:not(:disabled), input:not(:disabled), summary')]
    .filter((element) => element.getClientRects().length)
  const first = controls[0]; const last = controls.at(-1)
  if (!first) { event.preventDefault(); return }
  if (event.shiftKey && [first, dialog.value].includes(document.activeElement)) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && [last, dialog.value].includes(document.activeElement)) { event.preventDefault(); first.focus() }
}
</script>

<template>
  <Teleport to="body">
    <div class="recovery-backdrop">
      <section ref="dialog" class="recovery-dialog" role="dialog" aria-modal="true" aria-labelledby="recovery-title" tabindex="-1" @keydown="keyboard">
        <header class="recovery-header">
          <div><ShieldCheck :size="21" /><h2 id="recovery-title">核对恢复资料</h2></div>
          <button class="icon" title="关闭恢复核对" @click="emit('close')"><X :size="19" /></button>
        </header>
        <div class="recovery-body" :aria-busy="busy">
          <p class="intro">先核对，再恢复。选择只保存在这台电脑，不会立即覆盖任务或上传云端。</p>
          <p class="boundary">核对通过后，确认会在云端生成恢复版本，并把这次恢复结果安全接入本机。原有本机资料不会在核对阶段被覆盖。</p>
          <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
          <p v-if="busy" class="feedback progress" role="status">正在处理核对资料…关闭窗口可以停止等待。</p>
          <template v-if="page">
            <div class="review-summary"><strong>{{ page.differences }} 项差异</strong><span>已选择 {{ page.selectedCount }} 项 · 其余 {{ page.allCount - page.differences }} 项内容一致</span></div>
            <p v-if="page.staleLocal" class="feedback error" role="alert">本机资料已变化，这份核对已过期。请重新读取后再选择。</p>
            <p v-if="!page.totalCount" class="empty">本次没有内容差异。历史仍需重新对齐，不会直接恢复同步。</p>
            <CloudRecoveryItem v-for="item in page.items" :key="`${item.table}:${item.key}`" :item="item" :busy="busy" :stale="page.staleLocal"
              @choose="(side) => emit('choose', item, side)" />
            <nav class="pagination" aria-label="恢复差异分页">
              <button class="secondary" :disabled="busy || !canBack" @click="emit('back')"><ArrowLeft :size="14" />上一页</button>
              <span>{{ page.totalCount ? page.offset + 1 : 0 }}–{{ page.nextOffset }} / {{ page.totalCount }}</span>
              <button class="secondary" :disabled="busy || !page.hasMore" @click="emit('next')">下一页<ArrowRight :size="14" /></button>
            </nav>
            <p v-if="validation" class="feedback" :class="validation.valid ? 'success' : 'error'" role="status">
              {{ validation.valid ? (receipt ? '恢复版本已提交，本机资料已完成接入，可以继续同步。' : '关联检查通过。确认后将生成恢复版本，并接入本机资料。') : `这些选择还不能一起使用：${validation.issue.message}` }}
            </p>
            <ul v-if="validation?.issue?.details?.length" class="issue-details">
              <li v-for="(issue, index) in validation.issue.details" :key="index"><strong>{{ issue.title }}</strong>：{{ issue.message }}</li>
            </ul>
          </template>
        </div>
        <footer class="recovery-footer">
          <button class="secondary" :disabled="busy" @click="emit('refresh')"><RefreshCw :size="14" />重新读取</button>
          <div><button class="secondary" @click="emit('close')">稍后继续</button>
            <button v-if="!receipt" class="primary" :disabled="busy || !page || page.staleLocal || page.selectedCount !== page.differences"
              @click="validation?.valid ? emit('commit') : emit('validate')">{{ validation?.valid ? '确认恢复并生成同步版本' : '检查所选方案' }}</button>
            <button v-else class="primary" disabled>恢复完成，可关闭</button></div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.recovery-backdrop { position: fixed; inset: 0; z-index: 320; background: rgba(30,39,54,.32); padding: 20px; display: grid; place-items: center; }
.recovery-dialog { width: min(960px, 100%); max-height: calc(100vh - 40px); display: flex; flex-direction: column; overflow: hidden; background: #fff; border-radius: 10px; box-shadow: 0 18px 55px #172b452b; font: 13px "Microsoft YaHei UI", sans-serif; color: #303640; letter-spacing: 0; }
.recovery-header, .recovery-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 17px 22px; flex-shrink: 0; }
.recovery-header { border-bottom: 1px solid #e5e9ee; }
.recovery-header > div, .recovery-footer > div { display: flex; align-items: center; gap: 9px; }
.recovery-header svg { color: #4578cb; }
.recovery-header h2 { margin: 0; font-size: 18px; }
.recovery-body { overflow: auto; padding: 0 22px 16px; min-height: 0; }
.intro { line-height: 1.8; margin: 18px 0 7px; }
.boundary { font-size: 12px; line-height: 1.7; color: #758092; margin: 0 0 18px; }
.review-summary { display: flex; flex-wrap: wrap; gap: 12px; padding: 13px 0; border-bottom: 1px solid #e5e9ee; }
.review-summary span { color: #758092; }
.feedback { margin: 12px 0; padding: 11px 13px; line-height: 1.7; border-radius: 5px; overflow-wrap: anywhere; }
.error { background: #fff0ed; color: #a53e36; } .success { color: #27755b; background: #edf7f2; } .progress { color: #3567b8; background: #f0f5ff; }
.empty { padding: 25px 0; color: #758092; }
.issue-details { padding-left: 20px; color: #9b493e; line-height: 1.8; overflow-wrap: anywhere; }
.pagination { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; gap: 8px; color: #738094; }
.recovery-footer { border-top: 1px solid #e5e9ee; background: #fafbfd; flex-wrap: wrap; }
.secondary, .primary { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 7px 11px; border: 1px solid #d6dde6; background: #fff; color: #536075; border-radius: 5px; font: inherit; cursor: pointer; }
.primary { color: #fff; background: #376fe8; border-color: #376fe8; }
.icon { border: 0; background: transparent; cursor: pointer; padding: 6px; display: grid; place-items: center; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
@media (max-width: 540px) { .recovery-backdrop { padding: 10px; } .recovery-dialog { max-height: calc(100vh - 20px); } .recovery-header, .recovery-footer { padding: 12px; } .recovery-body { padding: 0 12px 12px; } }
</style>
