export const TASK_CHAIN_PALETTE = Object.freeze([
  Object.freeze({ accent: '#a9433e', tint: '#fff0ef', border: '#dfaaa7', line: '#edc5c2' }),
  Object.freeze({ accent: '#a75b1a', tint: '#fff4e7', border: '#e4b883', line: '#eed1b0' }),
  Object.freeze({ accent: '#775e13', tint: '#fff9dc', border: '#dcc878', line: '#eadca8' }),
  Object.freeze({ accent: '#26623e', tint: '#eaf6ee', border: '#9bc4a6', line: '#c0ddc7' }),
  Object.freeze({ accent: '#1e666c', tint: '#e9f7f6', border: '#91c8c7', line: '#c0e0df' }),
  Object.freeze({ accent: '#265dc2', tint: '#edf3ff', border: '#95b1e7', line: '#c4d4f2' }),
  Object.freeze({ accent: '#68458f', tint: '#f3eff9', border: '#b6a1d2', line: '#d5c8e6' })
])

export function buildTaskChainColorMap(chainIds = []) {
  const ids = [...new Set(Array.from(chainIds || []).filter((id) => typeof id === 'string' && id))]
    .sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
  return new Map(ids.map((id, index) => [id, index % TASK_CHAIN_PALETTE.length]))
}
