'use strict';
const $ = id => document.getElementById(id);
const labels = {
  'tasks:read': '查看事项', 'tasks:write': '修改事项', 'contacts:read': '查看联系人', 'contacts:write': '修改联系人',
  'reminders:read': '查看提醒', 'reminders:write': '修改提醒', 'memory:read': '读取记忆', 'memory:write': '保存记忆', 'audit:read': '查看操作记录'
};
let token = null;
let metadata = null;
let draft = null;
let timezone = 'Asia/Shanghai';
let pairing = null;
let selectedAgent = null;
let pairingTimer;
let expiryTimer;
let refreshing = false;

const status = (message, error = false) => {
  $('status').textContent = message;
  $('status').className = error ? 'error' : '';
};
const base64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const recentUse = value => {
  if (!value) return '尚未使用';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} 小时前`;
  return `${Math.round(minutes / 1440)} 天前`;
};

async function request(route, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${metadata.origin}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.message || '请求未完成，请稍后重试');
  }
  return response.status === 204 ? null : response.json();
}

async function login() {
  const oidc = await (await fetch(`${metadata.issuer}/.well-known/openid-configuration`)).json();
  const verifier = base64(crypto.getRandomValues(new Uint8Array(48)));
  const state = crypto.randomUUID();
  sessionStorage.setItem('bosstodo-login', JSON.stringify({
    verifier, state, confirmation: new URL(location.href).searchParams.get('confirmation')
  }));
  const challenge = base64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL(oidc.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: metadata.clientId, redirect_uri: `${metadata.origin}/account/agents`,
    response_type: 'code', scope: 'openid profile email', state,
    code_challenge: challenge, code_challenge_method: 'S256'
  });
  location.assign(url);
}

function textNode(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

const fieldLabels = {
  key: '引用名', id: '编号', name: '姓名', nickname: '昵称', aliases: '称呼', relationTags: '关系', organization: '单位',
  department: '部门', title: '名称', responsibilities: '职责', commonTasks: '常见事项', phone: '电话', email: '邮箱',
  wechat: '微信', notes: '备注', taskId: '事项编号', reminderId: '提醒编号', detail: '详情', detailMode: '详情形式',
  detailItems: '步骤内容', expectedResult: '预期结果', ownerType: '谁负责', ownerContactId: '负责人', listId: '清单',
  scheduleMode: '时间形式', dueAt: '任务日期', startAt: '开始时间', endAt: '结束时间', acceptanceRequired: '需要验收',
  isRequired: '必做事项', participantIds: '协作人', remindAt: '提醒时间', beforeMinutes: '提前分钟数',
  kind: '提醒类型', message: '提醒内容', reason: '提醒理由', nextAction: '下一步', action: '处理动作',
  note: '说明', followupAt: '下次提醒', result: '完成结果', value: '记忆内容', patch: '修改字段', reminder: '提醒设置'
};
const valueLabels = {
  boss: '我负责', contact: '指定人员', date: '日期', point: '具体时刻', range: '时间段', text: '正文',
  checklist: '步骤列表', do: '执行', follow_up: '跟进', waiting_reply: '等待回复', review: '验收',
  resolve: '已处理', snooze: '稍后提醒', acknowledge: '已知晓'
};
const formatTime = value => /^\d{4}-\d{2}-\d{2}T/.test(value || '') && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : value;

function showFields(container, fields, names = {}) {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      container.append(textNode('h4', fieldLabels[key] || key));
      showFields(container, value, names);
      continue;
    }
    const shown = typeof value === 'boolean' ? (value ? '是' : '否')
      : Array.isArray(value) ? value.map(item => typeof item === 'object' ? JSON.stringify(item) : names[item] || item).join('、')
        : value === null || value === '' ? '未设置' : names[value] || valueLabels[value] || formatTime(String(value));
    container.append(textNode('p', `${fieldLabels[key] || key}：${shown || '无'}`));
  }
}

function showDraft(value) {
  const container = $('draft');
  container.replaceChildren();
  const plan = value.plan;
  const actionNames = {
    update_task: '修改事项', complete_task: '完成事项', review_task: '验收事项', abandon_task: '放弃事项',
    delete_task: '删除事项', reorder_task_chain: '调整任务链', create_reminder: '添加提醒', resolve_reminder: '处理提醒', save_memory: '保存长期记忆'
  };
  const showAction = action => {
    const article = document.createElement('article');
    const input = { ...action.input };
    article.append(textNode('h3', actionNames[action.tool] || action.tool));
    for (const field of ['taskId', 'reminderId', 'ownerContactId']) {
      if (input[field] && value.entityNames?.[input[field]]) input[field] = value.entityNames[input[field]];
    }
    showFields(article, input, value.entityNames);
    container.append(article);
  };
  if (plan.tool === 'commit_task_plan') {
    const contacts = new Map(plan.input.plan.contacts.map(contact => [contact.key, contact.name]));
    for (const contact of plan.input.plan.contacts) {
      const article = document.createElement('article');
      article.append(textNode('h3', `${contact.id ? '修改' : '新增'}联系人：${contact.name}`),
        textNode('p', `关系：${{ internal: '内部人员', external: '外部联系人', family: '家人', personal: '个人关系' }[contact.relationType]}`));
      const { relationType, name, ...fields } = contact;
      showFields(article, fields);
      container.append(article);
    }
    for (const task of plan.input.plan.tasks) {
      const article = document.createElement('article');
      article.append(textNode('h3', task.title),
        textNode('p', `负责人：${task.ownerType === 'boss' ? '我' : contacts.get(task.ownerContactId) || task.ownerContactId}`));
      if (task.parentKey) article.append(textNode('p', `主事项：${plan.input.plan.tasks.find(item => item.key === task.parentKey)?.title || task.parentKey}`));
      article.append(textNode('p', `任务时间：${task.startAt ? `${formatTime(task.startAt)} 至 ${formatTime(task.endAt)}` : formatTime(task.dueAt) || '未设置'}（${timezone}）`));
      if (task.expectedResult) article.append(textNode('p', `预期结果：${task.expectedResult}`));
      if (task.detail) article.append(textNode('p', task.detail));
      showFields(article, {
        listId: task.listId, acceptanceRequired: task.acceptanceRequired, isRequired: task.isRequired,
        detailMode: task.detailMode, detailItems: task.detailItems, participantIds: task.participantIds.map(id => contacts.get(id) || id)
      });
      if (task.dependsOn.length) article.append(textNode('p', `前置事项：${task.dependsOn.map(key => plan.input.plan.tasks.find(item => item.key === key)?.title || key).join('、')}`));
      for (const reminder of task.reminders) {
        const at = reminder.remindAt || new Date(Date.parse(task.startAt || task.dueAt) - reminder.beforeMinutes * 60000).toISOString();
        article.append(textNode('p', `提醒：${formatTime(at)}${reminder.beforeMinutes !== undefined ? `，提前 ${reminder.beforeMinutes} 分钟` : ''}`));
        showFields(article, { kind: reminder.kind, message: reminder.message, reason: reminder.reason, nextAction: reminder.nextAction });
      }
      container.append(article);
    }
    for (const action of plan.input.plan.actions || []) showAction(action);
  } else showAction(plan);
  $('draft-section').hidden = false;
  $('confirm').disabled = Boolean(value.confirmed_at) || value.status !== 'draft';
}

function stopPairingTimers() {
  clearTimeout(pairingTimer);
  clearTimeout(expiryTimer);
}

function clearPairing() {
  stopPairingTimers();
  pairing = null;
  $('pairing-section').hidden = true;
  $('setup-text').value = '';
  $('setup-text').hidden = true;
  $('copy-result').textContent = '';
}

async function refresh() {
  if (!token || refreshing) return;
  refreshing = true;
  const current = token;
  try {
    const result = await request('/v1/agents');
    if (current !== token) return;
    $('agents').replaceChildren();
    const active = result.agents.filter(agent => agent.status === 'active');
    $('agents-empty').hidden = active.length > 0;
    for (const agent of active) {
      const item = document.createElement('li');
      const mark = document.createElement('span');
      mark.className = 'assistant-mark';
      mark.textContent = '✓';
      const copy = document.createElement('div');
      copy.append(textNode('strong', agent.display_name), textNode('small', `最近使用 ${recentUse(agent.last_used_at)}`));
      const manage = textNode('button', '管理');
      manage.onclick = () => showManage(agent);
      item.append(mark, copy, manage);
      $('agents').append(item);
    }
    if (selectedAgent && !active.some(agent => agent.agent_id === selectedAgent.agent_id)) {
      selectedAgent = null;
      $('manage-section').hidden = true;
    } else if (selectedAgent) {
      selectedAgent = active.find(agent => agent.agent_id === selectedAgent.agent_id);
    }
  } finally {
    refreshing = false;
  }
}

const selectedScopes = () => [...document.querySelectorAll('#scopes input:checked')].map(input => input.value);
function showScopeCount() {
  const count = selectedScopes().length;
  $('scope-count').textContent = count ? `已选 ${count} / ${Object.keys(labels).length} 项` : '请至少选择一项权限';
  $('authorize').disabled = !count;
}

async function copyPairing() {
  if (!pairing?.setupInstructions) throw new Error('配对指令不完整，请重新发起。');
  try {
    await navigator.clipboard.writeText(pairing.setupInstructions);
    $('setup-text').hidden = true;
    $('copy-result').textContent = '已复制。请粘贴到你常用 AI 助手的对话中。';
  } catch {
    $('setup-text').value = pairing.setupInstructions;
    $('setup-text').hidden = false;
    $('setup-text').select();
    $('copy-result').textContent = '自动复制失败，请手动复制下方指令。';
  }
}

async function pollPairing(pairingId) {
  if (pairing?.pairingId !== pairingId) return;
  try {
    const result = await request(`/v1/agent-pairings/${encodeURIComponent(pairingId)}`);
    if (pairing?.pairingId !== pairingId) return;
    pairing = { ...pairing, ...result };
    if (result.status === 'consumed') {
      if (!result.verified) {
        if (new Date(result.consumedAt || result.expiresAt).getTime() + 120000 <= Date.now()) {
          clearPairing();
          status('助手已完成配对，但连接验证尚未完成。请让它检查 MCP 并调用 get_context。', true);
          return;
        }
        $('copy-result').textContent = '助手已完成配对，正在验证连接……';
        pairingTimer = setTimeout(() => void pollPairing(pairingId), 2000);
        return;
      }
      stopPairingTimers();
      pairing.pairingCode = '';
      pairing.setupInstructions = '';
      clearPairing();
      await refresh();
      status('你的 AI 秘书已连接，现在可以开始交办事项。');
      return;
    }
    if (result.status !== 'pending') {
      clearPairing();
      status('这次配对已结束，请重新发起。', true);
      return;
    }
    pairingTimer = setTimeout(() => pollPairing(pairingId).catch(() => {
      $('copy-result').textContent = '连接状态暂时无法读取，正在自动重试。';
      pairingTimer = setTimeout(() => void pollPairing(pairingId), 2000);
    }), 2000);
  } catch (error) {
    $('copy-result').textContent = `${error.message} 正在自动重试。`;
    pairingTimer = setTimeout(() => void pollPairing(pairingId), 2000);
  }
}

async function createPairing(agentId = null) {
  const reconnect = Boolean(agentId);
  const scopes = reconnect ? selectedAgent.scopes : selectedScopes();
  if (!scopes.length) throw new Error('请至少选择一项权限');
  pairing = await request('/v1/agent-pairings', { agentId, scopes });
  $('grant-section').hidden = true;
  $('pairing-section').hidden = false;
  await copyPairing();
  const pairingId = pairing.pairingId;
  const remaining = Math.max(0, new Date(pairing.expiresAt).getTime() - Date.now());
  expiryTimer = setTimeout(() => {
    if (pairing?.pairingId === pairingId && pairing.status === 'pending') {
      clearPairing();
      status('配对已过期，请重新发起。', true);
    }
  }, remaining);
  pairingTimer = setTimeout(() => void pollPairing(pairingId), 1200);
  $('copy-result').textContent += reconnect ? ' 重新配对完成前，原连接仍可使用。' : '';
}

function showManage(agent) {
  selectedAgent = agent;
  $('manage-title').textContent = `管理“${agent.display_name}”`;
  $('agent-name').value = agent.display_name;
  $('manage-scopes').replaceChildren();
  for (const [scope, label] of Object.entries(labels)) {
    const item = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = scope;
    input.checked = agent.scopes?.includes(scope);
    item.append(input, document.createTextNode(label));
    $('manage-scopes').append(item);
  }
  $('manage-section').hidden = false;
  $('manage-section').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function run(action) {
  try {
    await action();
  } catch (error) {
    status(error.message, true);
  }
}

for (const [scope, label] of Object.entries(labels)) {
  const item = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = scope;
  input.checked = true;
  item.append(input, document.createTextNode(label));
  $('scopes').append(item);
}
$('scopes').onchange = showScopeCount;
showScopeCount();
$('login').onclick = () => run(login);
$('logout').onclick = () => {
  token = null;
  clearPairing();
  selectedAgent = null;
  sessionStorage.removeItem('bosstodo-login');
  $('workspace').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
  status('已退出本页登录');
};
$('new-agent').onclick = () => {
  $('grant-section').hidden = false;
  $('pairing-section').hidden = true;
  $('new-agent').focus();
};
$('cancel-grant').onclick = () => { $('grant-section').hidden = true; };
$('grant').onsubmit = event => {
  event.preventDefault();
  $('authorize').disabled = true;
  void run(async () => {
    await createPairing();
    status('已复制配对指令。把它发送给你的 AI 助手。');
  }).finally(() => showScopeCount());
};
$('copy-agent').onclick = () => run(copyPairing);
$('cancel-pairing').onclick = () => run(async () => {
  const current = pairing;
  clearPairing();
  if (current?.status === 'pending') await request(`/v1/agent-pairings/${encodeURIComponent(current.pairingId)}`, null, 'DELETE');
  status('已取消配对。');
});
$('close-manage').onclick = () => { $('manage-section').hidden = true; selectedAgent = null; };
$('save-name').onclick = () => run(async () => {
  const name = $('agent-name').value.trim();
  if (!name) throw new Error('请填写连接名称');
  await request(`/v1/agents/${encodeURIComponent(selectedAgent.agent_id)}`, { name }, 'PATCH');
  await refresh();
  status('连接名称已更新。');
});
$('save-scopes').onclick = () => run(async () => {
  const scopes = [...document.querySelectorAll('#manage-scopes input:checked')].map(input => input.value);
  if (!scopes.length) throw new Error('请至少保留一项权限');
  const added = scopes.filter(scope => !selectedAgent.scopes?.includes(scope));
  await request(`/v1/agents/${encodeURIComponent(selectedAgent.agent_id)}`, { scopes }, 'PATCH');
  selectedAgent.scopes = scopes;
  await refresh();
  status(added.length ? '访问权限已更新。新增权限需要重新配对后生效。' : '访问权限已更新。');
});
$('re-pair').onclick = () => run(() => createPairing(selectedAgent.agent_id));
$('disconnect').onclick = () => run(async () => {
  if (!window.confirm(`断开“${selectedAgent.display_name}”？其他助手不受影响。`)) return;
  await request(`/v1/agents/${encodeURIComponent(selectedAgent.agent_id)}`, null, 'DELETE');
  $('manage-section').hidden = true;
  await refresh();
  status('连接已断开，其他助手不受影响。');
});
$('confirm').onclick = () => run(async () => {
  if (!draft) return;
  await request(`/v1/agent-plans/${encodeURIComponent(draft.confirmation_id)}/confirm`, { payloadHash: draft.payload_hash });
  $('confirm').disabled = true;
  status('已确认，等待助手提交并核验结果');
});

run(async () => {
  metadata = await (await fetch('../.well-known/bosstodo')).json();
  $('mcp-address').value = metadata.mcpUrl || '';
  if (metadata.agentSkills?.url) $('skills-download').href = metadata.agentSkills.url;
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  if (!code) return;
  const saved = JSON.parse(sessionStorage.getItem('bosstodo-login') || 'null');
  sessionStorage.removeItem('bosstodo-login');
  if (!saved || saved.state !== url.searchParams.get('state')) throw new Error('登录校验失败，请重新登录');
  const response = await fetch('./token', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, verifier: saved.verifier })
  });
  const result = await response.json();
  const portalPath = `${new URL(metadata.origin).pathname.replace(/\/$/, '')}/account/agents`;
  history.replaceState(null, '', `${portalPath}${saved.confirmation ? `?confirmation=${encodeURIComponent(saved.confirmation)}` : ''}`);
  if (!response.ok || !result.access_token) throw new Error('登录未完成，请重试');
  token = result.access_token;
  const account = await request('/v1/account');
  timezone = account.profile?.timezone || timezone;
  $('workspace').hidden = false;
  $('login').hidden = true;
  $('logout').hidden = false;
  status('已登录');
  await refresh();
  const id = new URL(location.href).searchParams.get('confirmation');
  if (id) {
    draft = (await request(`/v1/agent-plans/${encodeURIComponent(id)}`)).draft;
    if (draft) showDraft(draft);
    else status('预览不存在或不属于当前账号', true);
  }
});
