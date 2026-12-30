// Vue reactive values are Proxies; Electron's structured clone rejects them.
// Every payload built from store data crosses IPC as a plain copy.
export function toPlain(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}
