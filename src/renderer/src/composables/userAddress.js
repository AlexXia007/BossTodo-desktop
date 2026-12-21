import { ref } from 'vue'

export const addressProfile = ref(null)
export const userAddress = ref('老板')
export const addressError = ref('')
let revision = 0

export async function refreshUserAddress(profileId) {
  const current = ++revision
  if (addressProfile.value !== profileId) {
    addressProfile.value = null
    userAddress.value = '老板'
  }
  addressError.value = ''
  if (!profileId) return
  try {
    const result = await window.bosstodo.cloud.userAddress()
    if (current === revision && result.profileId === profileId) {
      addressProfile.value = profileId
      userAddress.value = result.address
    }
  } catch {
    if (current === revision) addressError.value = '暂时无法读取用户称呼'
  }
}

export function ownerDisplayName(task) {
  return task.ownerType === 'boss' ? userAddress.value : task.ownerName
}

// Match only the standard history messages for their respective event types.
const historyMessages = {
  plan_confirmed: ['老板已确认整套安排'],
  submitted_for_review: ['提交老板验收', '必要子任务已完成，等待老板验收'],
  review_accepted: ['老板验收通过'],
  review_rejected: ['老板退回修改']
}
export function eventDisplayText(event) {
  return historyMessages[event.eventType]?.includes(event.content)
    ? event.content.replace('老板', () => userAddress.value) : event.content
}
