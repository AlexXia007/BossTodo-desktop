import { detailPlainText } from './detail-rich-text'

export function detailTextFromItems(items = []) {
  return items.map((item) => String(item?.text ?? '')).filter(Boolean).join('\n')
}

export function detailItemsFromText(detail = '', previousItems = []) {
  const previous = new Map()
  for (const item of previousItems) {
    const text = String(item?.text || '').trim()
    if (!previous.has(text)) previous.set(text, [])
    previous.get(text).push(item)
  }
  return detailPlainText(detail).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((text) => {
    const item = previous.get(text)?.shift()
    return item ? { ...item } : { id: crypto.randomUUID(), text, done: false }
  })
}

export function detailDraftForTask(task) {
  return {
    detail: String(task.detail ?? ''),
    detailMode: task.detailMode,
    detailItems: task.detailItems.map((item) => ({ ...item }))
  }
}
