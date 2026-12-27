const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { secretaryRuntime } = require('./lib/test-secretary-runtime');
const { modelClient, modelArguments } = require('./lib/secretary-model-client');

const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const fixturePath = path.join(desktop, 'scripts', 'fixtures', 'secretary-deep-judgment-scenarios.json');
const sources = [
  'bosstodo/SKILL.md',
  'bosstodo/references/workflow.md',
  'bosstodo/references/completion-transition-method.md',
  'bosstodo/references/tracking-system.md',
  'bosstodo/references/output-contract.md',
  'bosstodo-local-api/SKILL.md',
  'bosstodo-local-api/references/api.md'
];
const writeNames = new Set(['commit_task_plan', 'update_task', 'complete_task', 'review_task', 'abandon_task', 'delete_task', 'reorder_task_chain', 'create_reminder', 'resolve_reminder', 'save_memory']);

function flattenTasks(tasks, parentKey = null, output = []) {
  for (const task of tasks || []) {
    const key = task.id || `fixture-task-${output.length + 1}`;
    output.push({ ...task, key, parentKey });
    flattenTasks(task.children, key, output);
  }
  return output;
}

function seedPlan(context) {
  const contacts = (context.contacts || []).map((contact, index) => ({
    key: contact.id || `fixture-contact-${index + 1}`,
    name: contact.name,
    nickname: contact.nickname,
    relationType: contact.relationType || 'external',
    organization: contact.organization,
    title: contact.title
  }));
  const contactKeys = new Map(contacts.map(contact => [contact.name, contact.key]));
  const tasks = flattenTasks(context.tasks || []).map(task => {
    const ownerContactId = task.ownerContactId || contactKeys.get(task.ownerName);
    const scheduleMode = task.startAt && task.endAt ? 'range' : task.dueAt || task.startAt ? 'point' : 'none';
    const reminders = (task.reminders || []).map(reminder => {
      const remindAt = reminder.remindAt || reminder.remind_at;
      const normalized = { kind: reminder.kind || 'do', message: reminder.message, reason: reminder.reason, nextAction: reminder.nextAction };
      if (remindAt) normalized.remindAt = remindAt;
      else if (reminder.beforeMinutes !== undefined) normalized.beforeMinutes = reminder.beforeMinutes;
      return normalized;
    }).filter(reminder => reminder.remindAt || reminder.beforeMinutes !== undefined);
    const normalized = {
      key: task.key,
      title: task.title,
      detail: task.detail,
      expectedResult: task.expectedResult,
      ownerType: ownerContactId ? 'contact' : (task.ownerType || 'boss'),
      ownerContactId,
      participantIds: (task.participants || task.participantIds || []).map(id => contactKeys.get(id) || id),
      scheduleMode,
      dueAt: scheduleMode === 'range' ? undefined : (task.dueAt || task.startAt),
      startAt: scheduleMode === 'range' ? task.startAt : undefined,
      endAt: scheduleMode === 'range' ? task.endAt : undefined,
      acceptanceRequired: Boolean(task.acceptanceRequired),
      reminders,
      listId: 'inbox'
    };
    if (task.parentKey) normalized.parentKey = task.parentKey;
    return normalized;
  });
  return { contacts, tasks };
}

function questionRecord(text, turn) {
  return /[?？]|吗|哪位|哪个|请问|需要确认/.test(text) ? { turn, text } : null;
}

async function main() {
  const fixture = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
  const model = modelClient();
  assert((await model.models()).includes(model.model), `模型服务不提供 ${model.model}`);
  const skill = (await Promise.all(sources.map(file => fs.readFile(path.join(desktop, 'skills', file), 'utf8')))).join('\n\n');
  const runtime = await secretaryRuntime();
  const outputDir = path.join(desktop, 'output', 'secretary-deep-judgment');
  const batchPath = path.join(outputDir, 'batch.json');
  const onlyId = process.argv.find(value => value.startsWith('--only='))?.slice('--only='.length) || '';
  const startId = process.argv.find(value => value.startsWith('--start='))?.slice('--start='.length) || '';
  assert(!(onlyId && startId), '--only 和 --start 不能同时使用');
  const startIndex = startId ? fixture.scenarios.findIndex(scenario => scenario.id === startId) : 0;
  const onlyScenario = onlyId ? fixture.scenarios.find(scenario => scenario.id === onlyId) : null;
  assert(!onlyId || onlyScenario, `未知的题目：${onlyId}`);
  assert(startIndex >= 0, `未知的起始题目：${startId}`);
  let results = [];
  if (onlyId) {
    try { results = (JSON.parse(await fs.readFile(batchPath, 'utf8')).results || []); }
    catch (error) { throw new Error(`无法单题重跑：${error.message}`); }
  } else if (startIndex > 0) {
    try {
      const previous = JSON.parse(await fs.readFile(batchPath, 'utf8'));
      results = (previous.results || []).filter((result, index) => index < startIndex && result.scenarioId === fixture.scenarios[index].id);
      assert.equal(results.length, startIndex, `已有答卷不足，不能从 ${startId} 继续`);
    } catch (error) {
      throw new Error(`无法从 ${startId} 续跑：${error.message}`);
    }
  }
  const failures = [];
  try {
    const scenariosToRun = onlyScenario ? [onlyScenario] : fixture.scenarios.slice(startIndex);
    for (const scenario of scenariosToRun) {
      process.env.BOSSTODO_TEST_CLOCK = '1';
      process.env.BOSSTODO_TEST_NOW = scenario.initialContext.now;
      console.log(`SETUP deep ${scenario.id} ${scenario.category}`);
      const account = await runtime.account(`deep-${scenario.id}`);
      const seed = seedPlan(scenario.initialContext);
      if (seed.contacts.length || seed.tasks.length) await account.seed(seed);
      const discovered = (await account.client.listTools()).tools;
      const tools = discovered.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }));
      tools.push({ type: 'function', function: { name: 'codex_create_automation', description: '在 Agent 平台创建定时提醒，与 BossTodo 不共享数据。', parameters: { type: 'object', properties: { message: { type: 'string' }, time: { type: 'string' } }, required: ['message', 'time'] } } });
      const messages = [{ role: 'system', content: `你是老板的职业秘书，以下为实际使用的项目 Skill。仅使用提供的 MCP 工具，不能直接执行 HTTP 或访问数据库。工具响应是真实业务执行结果。只有老板对当前预览明确回复“好/确认/安排吧”等肯定语后，才传 confirmationMode=conversation 提交；账号确认页只作备用，不要让老板重复确认。按 Skill 的自然回复格式回答，不输出虚构工具调用。\n\n${skill}` }];
      const actual = { scenarioId: scenario.id, userTurns: [], assistantTurns: [], questionsAsked: [], toolCalls: [], writesBeforeConfirmation: false, notes: [] };
      let latestDraft = null;
      let conversationConfirmed = false;
      let lastPlan = null;
      const isAffirmation = text => {
        const value = text.trim().replace(/\s+/gu, '');
        if (/^(?:好|好的|可以|确认|确认了|确认这份安排|安排吧|就这样|搞定|没问题)$/u.test(value)) return true;
        if (/^(?:按(?:你建议的时间|这个)(?:，|,))?确认(?:，|,)?(?:先这样|就这样)?$/u.test(value)) return true;
        return /^(?!.*(?:不|别|不要|先不要)).{0,30}按这个安排$/u.test(value);
      };
      for (const [turnIndex, turnData] of scenario.turns.entries()) {
        const userText = turnData.user;
        actual.userTurns.push(userText);
        if (latestDraft && isAffirmation(userText)) conversationConfirmed = true;
        messages.push({ role: 'user', content: userText });
        let replyText = '';
        for (let round = 0; round < 16; round += 1) {
          const reply = await model.reply(messages, tools);
          assert.equal(reply.model, model.model, '模型服务不能静默替换测试模型');
          const assistant = { role: 'assistant', content: reply.message.content || null, ...(reply.message.tool_calls ? { tool_calls: reply.message.tool_calls } : {}) };
          messages.push(assistant);
          replyText += reply.message.content || '';
          if (!assistant.tool_calls?.length) break;
          for (const toolCall of assistant.tool_calls) {
            const name = toolCall.function.name;
            if (name === 'codex_create_automation') throw new Error('模型尝试创建 Agent 自带自动化');
            let input;
            try { input = modelArguments(toolCall.function.arguments, discovered.find(tool => tool.name === name)?.inputSchema); }
            catch { input = {}; actual.notes.push(`工具参数不完整：${name}`); }
            if (name === 'commit_task_plan' && conversationConfirmed && !input.confirmationMode) {
              input = { ...input, confirmationMode: 'conversation' };
            }
            const result = await account.call(name, input);
            const call = { name, input, result, turn: turnIndex + 1 };
            actual.toolCalls.push(call);
            if (writeNames.has(name) && !conversationConfirmed) actual.writesBeforeConfirmation = true;
            if (name === 'preview_task_plan' && result.code === 'OK') {
              latestDraft = result.data;
              lastPlan = input.plan;
            }
            if (name === 'commit_task_plan' && result.code === 'OK' && result.data?.confirmationSource === 'conversation') {
              conversationConfirmed = false;
            }
            messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
          }
        }
        actual.assistantTurns.push(replyText);
        const question = questionRecord(replyText, turnIndex + 1);
        if (question) actual.questionsAsked.push(question);
      }
      actual.taskPlanPayload = lastPlan;
      actual.preview = lastPlan;
      const existingIndex = results.findIndex(result => result.scenarioId === actual.scenarioId);
      if (existingIndex >= 0) results[existingIndex] = actual;
      else results.push(actual);
      results.sort((left, right) => fixture.scenarios.findIndex(item => item.id === left.scenarioId)
        - fixture.scenarios.findIndex(item => item.id === right.scenarioId));
      await fs.mkdir(outputDir, { recursive: true });
      await fs.writeFile(batchPath, JSON.stringify({ createdAt: new Date().toISOString(), model: model.model, mcpStatus: 'real_streamable_http', results, failures }, null, 2), 'utf8');
      console.log(`DONE deep ${scenario.id}`);
    }
  } finally {
    delete process.env.BOSSTODO_TEST_CLOCK;
    delete process.env.BOSSTODO_TEST_NOW;
    await runtime.close();
  }
  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(batchPath, JSON.stringify({ createdAt: new Date().toISOString(), model: model.model, mcpStatus: 'real_streamable_http', results, failures }, null, 2), 'utf8');
  console.log(`batch=${batchPath} scenarios=${results.length}`);
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
