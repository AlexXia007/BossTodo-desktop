<template>
  <TaskDetailField class="detail-editor" :icon="AlignLeft" label="任务描述">
    <div ref="editor" class="description-content" @focusout="collapseEmpty">
      <button v-if="!expanded && !hasContent" type="button" class="add-description" @click="expand">添加描述</button>
      <template v-else-if="mode === 'text'">
        <div class="detail-toolbar" role="toolbar" aria-label="任务描述格式">
          <button v-for="action in toolbarActions" :key="action.command" class="toolbar-button" type="button" :title="action.label" :aria-label="action.label" @mousedown.prevent @click="runCommand(action.command)">
            <component :is="action.icon" :size="15" />
          </button>
          <span class="toolbar-divider" />
          <button class="toolbar-button" type="button" title="添加链接" aria-label="添加链接" @mousedown.prevent @click="openLinkEditor"><Link2 :size="15" /></button>
          <button class="toolbar-button" type="button" title="添加表情" aria-label="添加表情" :aria-expanded="emojiOpen" @mousedown.prevent @click="toggleEmoji"><Smile :size="15" /></button>
          <button class="toolbar-button" type="button" title="提及联系人" aria-label="提及联系人" :aria-expanded="mentionOpen" @mousedown.prevent @click="toggleMention"><AtSign :size="15" /></button>
          <button class="toolbar-button" type="button" title="插入图片" aria-label="插入图片" @mousedown.prevent @click="openImagePicker"><ImagePlus :size="15" /></button>
        </div>
        <div ref="richInput" class="rich-input" contenteditable="true" role="textbox" aria-label="任务描述" data-placeholder="添加描述" @input="updateRichText" @blur="updateRichText" @keydown="handleKeydown" @paste="handlePaste" />
        <div v-if="linkOpen" class="editor-popover link-popover" @mousedown.stop>
          <input v-model="linkText" aria-label="链接文本" placeholder="显示文本" @keydown.enter.prevent="applyLink" />
          <input v-model="linkUrl" aria-label="链接地址" placeholder="https://" @keydown.enter.prevent="applyLink" />
          <div><button type="button" class="popover-primary" @click="applyLink">插入</button><button type="button" @click="linkOpen = false">取消</button></div>
        </div>
        <div v-if="emojiOpen" class="editor-popover emoji-popover" @mousedown.stop>
          <button v-for="emoji in emojis" :key="emoji" type="button" :aria-label="`插入${emoji}`" @click="insertText(emoji)">{{ emoji }}</button>
        </div>
        <div v-if="mentionOpen" class="editor-popover mention-popover" @mousedown.stop>
          <button v-for="contact in mentionContacts" :key="contact.id" type="button" @click="insertMention(contact)">
            <strong>{{ contact.name }}</strong><small>{{ contact.organization || contact.department || contact.userId }}</small>
          </button>
          <span v-if="!mentionContacts.length" class="popover-empty">暂无可提及的系统联系人</span>
        </div>
        <input ref="fileInput" class="hidden-file-input" type="file" accept="image/*" @change="insertImage" />
        <p v-if="editorMessage" class="editor-message" role="status">{{ editorMessage }}</p>
      </template>
      <template v-else>
        <div class="checklist-editor" aria-label="描述清单">
          <div v-for="(item, index) in items" :key="item.id" class="check-row">
            <button class="check-box" :class="{ checked: item.done }" :aria-label="item.done ? '标记未完成' : '标记完成'" @click="updateItem(index, { done: !item.done })">
              <Check v-if="item.done" :size="12" :stroke-width="3" />
            </button>
            <input :value="item.text" placeholder="事项内容" @input="updateItem(index, { text: $event.target.value })" />
            <button class="remove" title="删除这一行" @click="removeItem(index)"><X :size="15" /></button>
          </div>
          <button class="add-row" @click="addItem"><Plus :size="15" />添加一行</button>
        </div>
      </template>
    </div>
  </TaskDetailField>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import {
  AlignLeft, AtSign, Bold, Check, ImagePlus, Italic, Link2, List, ListChecks, Plus, Quote, Smile, Strikethrough,
  Underline, X
} from 'lucide-vue-next'
import { detailItemsFromText, detailTextFromItems } from '@/utils/detail-content'
import { detailImageDataUrl, detailPlainText, detailToHtml, sanitizeDetailHtml } from '@/utils/detail-rich-text'
import TaskDetailField from './TaskDetailField.vue'

const props = defineProps({
  detail: { type: String, default: '' },
  mode: { type: String, default: 'text' },
  items: { type: Array, default: () => [] },
  contacts: { type: Array, default: () => [] }
})
const emit = defineEmits(['update:detail', 'update:items'])
const expanded = ref(false)
const editor = ref(null)
const richInput = ref(null)
const fileInput = ref(null)
const linkOpen = ref(false)
const emojiOpen = ref(false)
const mentionOpen = ref(false)
const linkText = ref('')
const linkUrl = ref('')
const editorMessage = ref('')
const savedRange = ref(null)
const hasContent = computed(() => Boolean(detailPlainText(props.detail).trim()) || props.items.some(item => item.text?.trim()))
const mentionContacts = computed(() => props.contacts.filter((contact) => contact.userId))
const emojis = ['👍', '✅', '🎯', '💡', '📌', '🚀', '🙏', '🎉', '⚠️', '🔥', '🙂', '❤️']
const toolbarActions = [
  { command: 'bold', label: '加粗', icon: Bold },
  { command: 'strikeThrough', label: '删除线', icon: Strikethrough },
  { command: 'italic', label: '斜体', icon: Italic },
  { command: 'underline', label: '下划线', icon: Underline },
  { command: 'insertOrderedList', label: '有序列表', icon: List },
  { command: 'insertUnorderedList', label: '无序列表', icon: ListChecks },
  { command: 'formatBlock:blockquote', label: '引用', icon: Quote }
]

async function expand() {
  expanded.value = true
  if (props.mode === 'checklist' && !props.items.length) addItem()
  await nextTick()
  syncRichInput()
  ;(richInput.value || editor.value?.querySelector('.check-row input'))?.focus()
}

function collapseEmpty() {
  window.setTimeout(() => {
    if (!hasContent.value && !editor.value?.contains(document.activeElement)) expanded.value = false
  }, 0)
}

function syncRichInput() {
  if (!richInput.value || props.mode !== 'text') return
  const html = detailToHtml(props.detail)
  if (richInput.value.innerHTML !== html && document.activeElement !== richInput.value) richInput.value.innerHTML = html
}

watch(() => [props.detail, props.mode], () => nextTick(() => {
  if (props.mode === 'text') syncRichInput()
}))
onMounted(() => nextTick(syncRichInput))

function emitRichContent() {
  if (!richInput.value) return
  const sanitized = sanitizeDetailHtml(richInput.value.innerHTML)
  if (new TextEncoder().encode(sanitized).byteLength > 900_000) {
    richInput.value.innerHTML = detailToHtml(props.detail)
    editorMessage.value = '描述内容过大，已保留上次保存内容。请缩小图片或拆分文本。'
    return
  }
  if (richInput.value.innerHTML !== sanitized) richInput.value.innerHTML = sanitized
  emit('update:detail', sanitized)
  emit('update:items', detailItemsFromText(detailPlainText(sanitized), props.items))
  editorMessage.value = ''
}

function updateRichText() {
  emitRichContent()
}

function runCommand(command) {
  richInput.value?.focus()
  if (command.startsWith('formatBlock:')) document.execCommand('formatBlock', false, command.split(':')[1])
  else document.execCommand(command, false)
  emitRichContent()
}

function handleKeydown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    openLinkEditor()
  }
}

function handlePaste(event) {
  const image = [...(event.clipboardData?.items || [])].find((item) => item.type.startsWith('image/'))
  if (!image) return
  event.preventDefault()
  void insertImageFile(image.getAsFile())
}

function insertText(value) {
  emojiOpen.value = false
  mentionOpen.value = false
  richInput.value?.focus()
  restoreSavedSelection()
  document.execCommand('insertText', false, value)
  emitRichContent()
}

function saveSelection() {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  return richInput.value?.contains(range.commonAncestorContainer) ? range.cloneRange() : null
}

function toggleEmoji() {
  savedRange.value = saveSelection()
  emojiOpen.value = !emojiOpen.value
  mentionOpen.value = false
  linkOpen.value = false
}

function toggleMention() {
  savedRange.value = saveSelection()
  mentionOpen.value = !mentionOpen.value
  emojiOpen.value = false
  linkOpen.value = false
}

function insertMention(contact) {
  mentionOpen.value = false
  richInput.value?.focus()
  restoreSavedSelection()
  const node = document.createElement('span')
  node.className = 'detail-mention'
  node.dataset.mention = 'true'
  node.dataset.userId = contact.userId
  node.textContent = `@${contact.name}`
  insertNodeAtSelection(node)
  emitRichContent()
}

function openLinkEditor() {
  savedRange.value = saveSelection()
  linkOpen.value = true
  emojiOpen.value = false
  mentionOpen.value = false
  linkText.value = savedRange.value?.toString() || ''
  linkUrl.value = ''
  nextTick(() => document.querySelector('.link-popover input')?.focus())
}

function applyLink() {
  const url = linkUrl.value.trim()
  const text = linkText.value.trim() || url
  if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url)) {
    editorMessage.value = '请输入 http(s) 或 mailto 链接'
    return
  }
  linkOpen.value = false
  const range = savedRange.value
  savedRange.value = null
  richInput.value?.focus()
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.target = '_blank'
  anchor.rel = 'noreferrer noopener'
  if (range && richInput.value?.contains(range.commonAncestorContainer)) {
    if (range.collapsed) anchor.textContent = text
    else anchor.append(range.extractContents())
    range.insertNode(anchor)
    moveCaretAfter(anchor)
  } else {
    anchor.textContent = text
    insertNodeAtSelection(anchor)
  }
  emitRichContent()
}

async function insertImage(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) await insertImageFile(file)
}

function openImagePicker() {
  savedRange.value = saveSelection()
  fileInput.value?.click()
}

async function insertImageFile(file) {
  if (!file) return
  try {
    const dataUrl = await detailImageDataUrl(file)
    richInput.value?.focus()
    restoreSavedSelection()
    const image = document.createElement('img')
    image.src = dataUrl
    image.alt = file.name
    insertNodeAtSelection(image)
    emitRichContent()
  } catch (error) {
    editorMessage.value = error.message || '图片插入失败'
  }
}

function restoreSavedSelection() {
  const range = savedRange.value
  savedRange.value = null
  if (!range || !richInput.value?.contains(range.commonAncestorContainer)) return
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function insertNodeAtSelection(node) {
  const selection = window.getSelection()
  if (selection?.rangeCount && richInput.value?.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0)
    range.deleteContents()
    range.insertNode(node)
    moveCaretAfter(node)
    return
  }
  richInput.value?.append(node)
  moveCaretAfter(node)
}

function moveCaretAfter(node) {
  const selection = window.getSelection()
  const range = document.createRange()
  range.setStartAfter(node)
  range.collapse(true)
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function updateItem(index, patch) {
  updateItems(props.items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item))
}

function removeItem(index) {
  updateItems(props.items.filter((item, itemIndex) => itemIndex !== index))
}

function addItem() {
  updateItems([...props.items, { id: crypto.randomUUID(), text: '', done: false }])
}

function updateItems(items) {
  emit('update:items', items)
  emit('update:detail', detailTextFromItems(items))
}
</script>

<style scoped>
.description-content { position: relative; min-height: 32px; }
.add-description { display: block; width: 100%; min-height: 32px; padding: 5px 0; border: 0; background: transparent; color: #969da7; font: inherit; font-size: 14px; line-height: 1.6; text-align: left; cursor: text; }
.add-description:hover { color: #2f66d6; }
.detail-toolbar { min-height: 30px; display: flex; align-items: center; flex-wrap: wrap; gap: 1px; border-bottom: 1px solid #eef1f5; margin-bottom: 3px; }
.toolbar-button, .remove, .check-box, .add-row { border: 0; background: transparent; display: inline-flex; align-items: center; justify-content: center; }
.toolbar-button { width: 27px; height: 27px; border-radius: 4px; color: #7d8794; cursor: pointer; }
.toolbar-button:hover, .toolbar-button[aria-expanded='true'] { background: #edf1f6; color: #2f66d6; }
.toolbar-divider { width: 1px; height: 17px; margin: 0 3px; background: #e3e7ed; }
.rich-input { min-height: 76px; max-height: 360px; overflow-y: auto; padding: 4px 0 7px; outline: 0; color: #3d4652; font-size: 14px; line-height: 1.65; white-space: normal; user-select: text; }
.rich-input:empty::before { content: attr(data-placeholder); color: #969da7; pointer-events: none; }
.rich-input :deep(p) { margin: 0 0 5px; }
.rich-input :deep(del), .rich-input :deep(s), .rich-input :deep(strike) { text-decoration: line-through; }
.rich-input :deep(ol), .rich-input :deep(ul) { margin: 4px 0 6px; padding-left: 23px; }
.rich-input :deep(blockquote) { margin: 6px 0; padding: 3px 10px; border-left: 3px solid #9eb5dd; color: #68758a; background: #f6f8fb; }
.rich-input :deep(a) { color: #2f66d6; text-decoration: underline; }
.rich-input :deep(img) { display: block; max-width: 100%; max-height: 280px; margin: 7px 0; border-radius: 5px; object-fit: contain; }
.rich-input :deep(.detail-mention) { padding: 1px 4px; border-radius: 4px; color: #245fce; background: #edf3ff; }
.checklist-editor { display: grid; gap: 2px; }
.check-row { display: grid; grid-template-columns: 20px 1fr 26px; align-items: center; gap: 7px; min-height: 36px; border-bottom: 1px solid #edf0f3; }
.check-box { width: 17px; height: 17px; border: 1.5px solid #a9b0ba; border-radius: 4px; color: white; }
.check-box.checked { background: #376fe8; border-color: #376fe8; }
.check-row input { min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; color: #303640; user-select: text; }
.remove { color: #a2a8b1; opacity: 0; }
.check-row:hover .remove, .check-row:focus-within .remove { opacity: 1; }
.add-row { width: max-content; gap: 6px; height: 34px; color: #6e7785; font-size: 12px; }
.add-row:hover { color: #2f66d6; }
.hidden-file-input { display: none; }
.editor-popover { position: absolute; z-index: 15; top: 34px; right: 4px; padding: 7px; border: 1px solid #dce3ed; border-radius: 6px; background: #fff; box-shadow: 0 10px 24px rgba(28,40,58,.15); }
.link-popover { width: 210px; display: grid; gap: 6px; }
.link-popover input { width: 100%; box-sizing: border-box; min-height: 28px; border: 1px solid #dfe4eb; border-radius: 4px; padding: 0 7px; outline: 0; font: inherit; font-size: 11px; }
.link-popover div { display: flex; justify-content: flex-end; gap: 5px; }
.link-popover button { min-height: 26px; padding: 0 8px; border: 0; border-radius: 4px; background: #f0f3f7; color: #667181; font-size: 11px; cursor: pointer; }
.link-popover .popover-primary { color: #fff; background: #376fe8; }
.emoji-popover { width: 174px; display: grid; grid-template-columns: repeat(6, 1fr); gap: 2px; }
.emoji-popover button { width: 25px; height: 25px; border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.emoji-popover button:hover { background: #edf1f6; }
.mention-popover { width: 180px; max-height: 190px; overflow-y: auto; display: grid; gap: 2px; }
.mention-popover button { display: grid; gap: 1px; min-height: 34px; padding: 4px 6px; border: 0; border-radius: 4px; background: transparent; color: #3d4652; text-align: left; cursor: pointer; }
.mention-popover button:hover { background: #f1f5fb; }
.mention-popover small, .popover-empty { color: #929aa5; font-size: 10px; }
.editor-message { margin: 4px 0 0; color: #a45a3b; font-size: 11px; }
</style>
