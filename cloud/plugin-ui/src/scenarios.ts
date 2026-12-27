export type Locale = 'zh-CN' | 'en';
export type ScenarioId = 'today' | 'overdue' | 'tomorrow' | 'delegate' | 'followup' | 'review';
export type ScenarioCopy = { title: string; description: string; action: string; prompt: string };
export type Scenario = { id: ScenarioId; copy: Record<Locale, ScenarioCopy> };

export function resolveLocale(value?: string): Locale {
  return value?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export const scenarios: readonly Scenario[] = [
  { id: 'today', copy: {
    'zh-CN': { title: '安排今天', description: '看看今天要做的事，理清先后顺序，给重要的事留出时间。', action: '开始安排', prompt: '请用 BossTodo 查看我今天的事项，结合当前时间、时区和已有提醒，建议处理顺序并指出时间冲突。先给我建议，暂时不要修改任务或提醒。' },
    en: { title: 'Plan today', description: 'See what is ahead, decide what comes first, and make room for what matters.', action: 'Plan my day', prompt: 'Use BossTodo to review my tasks for today using my current time, time zone, and existing reminders. Suggest an order and point out scheduling conflicts. Show suggestions first; do not change tasks or reminders yet.' },
  } },
  { id: 'overdue', copy: {
    'zh-CN': { title: '处理逾期', description: '重新看看没做完的事，决定改期、拆解，还是放下。', action: '查看逾期', prompt: '请用 BossTodo 查看我未完成的逾期事项，结合原来的责任、时间和提醒，建议哪些改期、哪些需要拆解或放弃。先展示建议，未经我确认不要批量修改、放弃或删除。' },
    en: { title: 'Review overdue tasks', description: 'Revisit unfinished work and decide what to reschedule, break down, or let go.', action: 'Review overdue', prompt: 'Use BossTodo to review my unfinished overdue tasks, considering their owners, schedules, and reminders. Suggest what to reschedule, break down, or drop. Show suggestions first; do not change, abandon, or delete anything without my confirmation.' },
  } },
  { id: 'tomorrow', copy: {
    'zh-CN': { title: '规划明天', description: '提前看看明天的安排，把准备工作留在从容的时候。', action: '规划明天', prompt: '请用 BossTodo 查看我明天的事项和相关前置工作，指出时间冲突以及需要提前准备的事情。按我的时区说明日期，先给建议，暂时不要修改任务或提醒。' },
    en: { title: 'Plan tomorrow', description: 'Look ahead and leave enough time to prepare before your day begins.', action: 'Plan tomorrow', prompt: 'Use BossTodo to review tomorrow’s tasks and their prerequisites. Highlight scheduling conflicts and anything that needs preparation. Use my time zone and show the date. Suggest a plan without changing tasks or reminders yet.' },
  } },
  { id: 'delegate', copy: {
    'zh-CN': { title: '交办事项', description: '把要办的事说清楚，一起安排负责人、交付时间和后续跟进。', action: '开始交办', prompt: '我想用 BossTodo 交办一件事。请先让我描述要办的事情，再帮我理清结果、负责人、时间和后续跟进；信息不足时一次只问一个关键问题。现在还没有具体任务，不要先创建事项。' },
    en: { title: 'Delegate a task', description: 'Describe the work, agree on an owner and deadline, and plan the follow-up.', action: 'Start delegating', prompt: 'I want to delegate some work using BossTodo. Let me describe it first, then help clarify the result, owner, deadline, and follow-up. Ask one essential question at a time if needed. I have not provided a task yet; do not create one now.' },
  } },
  { id: 'followup', copy: {
    'zh-CN': { title: '跟进结果', description: '看看交出去的事，下一次该问谁、问什么、什么时候再看。', action: '查看跟进', prompt: '请用 BossTodo 查看我交办的未完成事项、等待结果的记录和跟进提醒，列出现在值得跟进的事并建议下一步。先查询和建议，不要自动联系任何人，也不要在没有真实结果时说已经通知。' },
    en: { title: 'Follow up', description: 'Know whose update you need, what to ask, and when to check back.', action: 'Review follow-ups', prompt: 'Use BossTodo to review unfinished delegated work, recorded waiting states, and follow-up reminders. Identify what needs attention and suggest next steps. Read and advise first; do not contact anyone or claim a notification was sent without a real sending result.' },
  } },
  { id: 'review', copy: {
    'zh-CN': { title: '验收交付', description: '看看待确认的成果，决定通过还是退回，继续跟到有结果。', action: '查看交付', prompt: '请用 BossTodo 查看待我验收的事项，说明预期交付和已有进展，等我决定通过或退回。现在先查询；退回时在原任务内处理，不要另建重复主事项，也不要把未交付的事项当成已收到成果。' },
    en: { title: 'Review deliverables', description: 'Check the expected result, accept the work, or return it for another pass.', action: 'Review deliverables', prompt: 'Use BossTodo to list tasks awaiting my acceptance, with their expected results and recorded progress. Wait for my decision to accept or return the work. Read first. Keep rework in the original task tree and do not assume an undelivered result has arrived.' },
  } },
] as const;

export const pageCopy = {
  'zh-CN': { title: '今天，先处理哪件事？', subtitle: '安排时间、交代工作，接着跟进到有结果。', label: '选择要处理的事', sample: '示意', preparing: '正在连接聊天…', sending: '正在打开聊天…', sent: '已发送到聊天，接着聊就好。', unsupported: '可以复制这段话，在聊天中开始。', failed: '暂时没能打开聊天，可以复制请求后继续。', unknown: '还没有收到发送回执。先查看聊天，避免重复发送。', copy: '复制到聊天', copied: '已复制', copyFailed: '请选中下方文字复制。', help: '使用帮助', privacy: '隐私政策', terms: '服务条款', support: '联系支持', retry: '重新连接', promptLabel: '聊天请求', loadingFailed: '聊天连接尚未就绪。您仍可复制场景请求。' },
  en: { title: 'What needs your attention today?', subtitle: 'Plan your time, hand over work, and follow through to a result.', label: 'Choose a starting point', sample: 'Example', preparing: 'Connecting to chat…', sending: 'Opening chat…', sent: 'Sent to chat. Continue the conversation there.', unsupported: 'Copy this request to get started in chat.', failed: 'Chat could not be opened. You can copy the request to continue.', unknown: 'No delivery receipt yet. Check your chat before sending again.', copy: 'Copy to chat', copied: 'Copied', copyFailed: 'Select the text below to copy it.', help: 'Help', privacy: 'Privacy', terms: 'Terms', support: 'Support', retry: 'Reconnect', promptLabel: 'Chat request', loadingFailed: 'Chat is not connected yet. You can still copy a request.' },
} as const;
