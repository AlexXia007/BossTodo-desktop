export function agentSetup(pairing, mcpUrl) {
  const url = new URL(mcpUrl)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('请先核对 MCP 地址，复制指令不包含私密参数。')
  }
  if (!pairing?.pairingId || !pairing?.pairingCode || !pairing?.accountId || !pairing?.setupInstructions) {
    throw new Error('云端尚未返回完整的配对指令，请更新云服务后重试。')
  }
  const text = String(pairing.setupInstructions)
  for (const required of [url.href, pairing.pairingId, pairing.pairingCode, pairing.accountId, 'bosstodo', 'get_context']) {
    if (!text.includes(required)) throw new Error('配对指令不完整，请重新发起。')
  }
  if (text.includes('bosstodo_at_')) throw new Error('配对指令不能包含持续访问凭证。')
  return text
}
