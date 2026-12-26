// Pin the published bundle independently of unreleased desktop versions.
export const skillsUrl = 'https://github.com/AlexXia007/BossTodo-desktop/releases/download/boss-todo-3.0.0-rc.1/BossTodo-Skills-3.0.0-rc.1.zip'
const skillsHash = '6bd5591ca21abc85187e9b0a1ac337e0983348ec6f9238cd3fb6048d18b9a24c'

export function agentSetup(mcpUrl) {
  const url = new URL(mcpUrl)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('请先核对 MCP 地址，复制指令不包含私密参数。')
  }
  return [
    '请帮我完成 BossTodo MCP 接入配置，并安装两份秘书 Skill。只配置当前助手，保留已有自定义文件和其他连接。',
    '1. 检查 ai-secretary-codex-core 和 bosstodo-mcp。优先使用本机 BossTodo 安装目录中的 resources/skills。',
    `缺少时下载 ${skillsUrl}，核对 SHA-256：${skillsHash}，不匹配就停止。`,
    '按当前客户端的方式安装两个完整目录。Windows 上使用 .agents/skills 的客户端可在 resources 或 ZIP 解压目录执行 pwsh -NoProfile -File scripts/install-skills.ps1。',
    `2. 登记远程 MCP "bosstodo"，传输 Streamable HTTP，BOSSTODO_MCP_URL=${url.href}`,
    '使用安全设置或 BOSSTODO_MCP_TOKEN 提供 Bearer 授权。缺少时引导我在安全设置中填写，不要在聊天中索取、显示或记录密钥。',
    '3. 重新加载并确认两份 Skill 已发现，调用 tools/list 和只读 get_context 核对账号、空间与权限。只报告实际结果和未完成步骤，不创建测试事项。'
  ].join('\n')
}
