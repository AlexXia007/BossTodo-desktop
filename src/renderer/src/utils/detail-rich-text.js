const ALLOWED_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'DEL', 'S', 'STRIKE', 'EM', 'I', 'U', 'OL', 'UL', 'LI', 'BLOCKQUOTE', 'A', 'IMG', 'SPAN', 'DIV'])
const DATA_IMAGE_LIMIT = 900_000

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function textToHtml(value = '') {
  return String(value)
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('')
}

function safeUrl(value = '') {
  const url = String(value).trim()
  if (/^(https?:|mailto:)/i.test(url)) return url
  return ''
}

function sanitizeNode(node, targetDocument) {
  if (node.nodeType === Node.TEXT_NODE) return targetDocument.createTextNode(node.nodeValue || '')
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const tag = node.tagName.toUpperCase()
  if (!ALLOWED_TAGS.has(tag)) {
    const fragment = targetDocument.createDocumentFragment()
    for (const child of node.childNodes) {
      const sanitized = sanitizeNode(child, targetDocument)
      if (sanitized) fragment.appendChild(sanitized)
    }
    return fragment
  }
  const element = targetDocument.createElement(tag.toLowerCase())
  if (tag === 'A') {
    const href = safeUrl(node.getAttribute('href'))
    if (!href) return targetDocument.createTextNode(node.textContent || '')
    element.setAttribute('href', href)
    element.setAttribute('target', '_blank')
    element.setAttribute('rel', 'noreferrer noopener')
  }
  if (tag === 'IMG') {
    const src = node.getAttribute('src') || ''
    if (!/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(src) || src.length > DATA_IMAGE_LIMIT) return null
    element.setAttribute('src', src)
    element.setAttribute('alt', node.getAttribute('alt') || '图片')
    element.setAttribute('loading', 'lazy')
  }
  if (tag === 'SPAN' && node.dataset.userId) {
    element.dataset.userId = node.dataset.userId
    element.dataset.mention = 'true'
    element.className = 'detail-mention'
  }
  for (const child of node.childNodes) {
    const sanitized = sanitizeNode(child, targetDocument)
    if (sanitized) element.appendChild(sanitized)
  }
  return element
}

export function sanitizeDetailHtml(value = '') {
  if (typeof document === 'undefined') return String(value || '')
  const template = document.createElement('template')
  template.innerHTML = String(value || '')
  const output = document.createElement('div')
  for (const child of template.content.childNodes) {
    const sanitized = sanitizeNode(child, document)
    if (sanitized) output.appendChild(sanitized)
  }
  return output.innerHTML
}

export function detailToHtml(value = '') {
  const text = String(value || '')
  if (!text) return ''
  return /<\/?[a-z][\s\S]*>/i.test(text) ? sanitizeDetailHtml(text) : textToHtml(text)
}

export function detailPlainText(value = '') {
  if (!value) return ''
  if (typeof document === 'undefined' || !/<\/?[a-z][\s\S]*>/i.test(value)) return String(value)
  const template = document.createElement('template')
  template.innerHTML = sanitizeDetailHtml(value)
  const readNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || ''
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const tag = node.tagName.toUpperCase()
    if (tag === 'BR') return '\n'
    if (tag === 'IMG') return node.getAttribute('alt') || ''
    const content = [...node.childNodes].map(readNode).join('')
    return ['P', 'DIV', 'LI', 'BLOCKQUOTE'].includes(tag) ? `${content}\n` : content
  }
  return [...template.content.childNodes]
    .map(readNode)
    .join('')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function detailPreviewText(value = '', maxLength = 42) {
  return detailPlainText(value).replace(/\s+/g, ' ').slice(0, maxLength)
}

export function detailImageDataUrl(file, maxWidth = 1400) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('图片解析失败'))
      image.onload = () => {
        const scale = Math.min(1, maxWidth / image.width)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.86)
        if (dataUrl.length > DATA_IMAGE_LIMIT) return reject(new Error('图片压缩后仍过大，请选择更小的图片'))
        resolve(dataUrl)
      }
      image.src = reader.result
    }
    reader.readAsDataURL(file)
  })
}

export { DATA_IMAGE_LIMIT }
