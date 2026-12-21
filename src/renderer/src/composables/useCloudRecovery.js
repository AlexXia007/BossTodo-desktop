import { onBeforeUnmount, shallowRef, watch } from 'vue'

export function useCloudRecovery(state) {
  const api = window.bosstodo.cloud
  const visible = shallowRef(false)
  const busy = shallowRef(false)
  const page = shallowRef(null)
  const error = shallowRef('')
  const validation = shallowRef(null)
  const receipt = shallowRef(null)
  const profileId = shallowRef(null)
  let generation = 0
  const offsets = shallowRef([0])

  async function run(operation) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    const token = generation
    try {
      const result = await operation()
      if (token !== generation) return
      return result
    } catch (cause) {
      if (token === generation) {
        const message = (cause.message || '').replace(/^Error invoking remote method '[^']+': /, '')
          .replace(/^(?:(?:Error|SyncError):\s*)+/, '')
        error.value = /[\u4e00-\u9fff]/.test(message) ? message : '核对暂未完成，本机资料和已有选择仍保留。'
      }
    } finally {
      if (token === generation) busy.value = false
    }
  }

  async function open(restart = false) {
    if (busy.value || state.value?.busy) return
    profileId.value = state.value?.activeId
    visible.value = true
    validation.value = null
    const token = generation
    const result = await run(() => api.recoveryOpen(profileId.value, { restart }))
    if (token === generation && result) { page.value = result; offsets.value = [0] }
  }
  async function navigate(offset, backward = false) {
    const token = generation
    const result = await run(() => api.recoveryPage(profileId.value, page.value.id, { offset }))
    if (token === generation && result) {
      page.value = result
      offsets.value = backward ? offsets.value.slice(0, -1) : [...offsets.value, offset]
    }
  }
  async function choose(item, side) {
    validation.value = null
    const token = generation
    const result = await run(async () => {
      await api.recoveryChoose(profileId.value, page.value.id, { table: item.table, key: item.key, side })
      return api.recoveryPage(profileId.value, page.value.id, { offset: page.value.offset })
    })
    if (token === generation && result) page.value = result
  }
  async function validate() {
    validation.value = null
    const token = generation
    const result = await run(() => api.recoveryValidate(profileId.value, page.value.id))
    if (token === generation && result) validation.value = result
  }
  async function commit() {
    if (busy.value || !validation.value?.valid || !page.value) return
    const token = generation
    const result = await run(() => api.recoveryCommit(profileId.value, page.value.id))
    if (token === generation && result) receipt.value = result
  }
  function close() {
    const id = profileId.value
    generation++
    visible.value = false
    busy.value = false
    page.value = null
    validation.value = null
    receipt.value = null
    error.value = ''
    if (id) api.recoveryCancel(id).catch(() => {})
  }
  watch(() => state.value?.activeId, (id, previous) => { if (previous && id !== previous) close() })
  onBeforeUnmount(close)
  return { visible, busy, page, error, validation, receipt, offsets, open, navigate, choose, validate, commit, close }
}
