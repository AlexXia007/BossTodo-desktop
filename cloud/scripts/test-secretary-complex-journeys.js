const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { secretaryRuntime } = require('./lib/test-secretary-runtime');
const { modelClient, modelArguments } = require('./lib/secretary-model-client');

const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const sources = [
  'bosstodo/SKILL.md',
  'bosstodo/references/workflow.md',
  'bosstodo/references/manager-difference-model.md',
  'bosstodo/references/tracking-system.md',
  'bosstodo/references/completion-transition-method.md',
  'bosstodo/references/scenario-playbook.md',
  'bosstodo/references/output-contract.md',
  'bosstodo-local-api/SKILL.md',
  'bosstodo-local-api/references/api.md'
];
const scenarioNames = [
  'scope-first-question',
  'multi-stage-delegation-calendar',
  'external-reply-escalation',
  'review-rework-loop'
];
const selection = process.argv.find(value => value.startsWith('--scenarios='))?.slice('--scenarios='.length)
  || process.env.BOSSTODO_COMPLEX_EVAL_SCENARIOS;
const selected = selection?.split(',').map(value => value.trim()).filter(Boolean) || scenarioNames;
assert(selected.length && selected.every(name => scenarioNames.includes(name)), '未知的复杂秘书评测场景');
const wanted = name => selected.includes(name);
const writeNames = new Set([
  'commit_task_plan', 'update_task', 'complete_task', 'review_task', 'abandon_task',
  'delete_task', 'reorder_task_chain', 'create_reminder', 'resolve_reminder', 'save_memory'
]);

function localDatePlus(localDate, days) {
  return new Date(Date.parse(`${localDate}T00:00:00+08:00`) + days * 86400000)
    .toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

function dateAt(date, time) {
  return Date.parse(`${date}T${time}:00+08:00`);
}

function allPlanReminders(plan) {
  return [
    ...(plan.tasks || []).flatMap(task => (task.reminders || []).map(reminder => ({ ...reminder, task }))),
    ...(plan.actions || [])
      .filter(action => action.tool === 'create_reminder')
      .map(action => ({ ...action.input.reminder, taskId: action.input.taskId }))
  ];
}

function plannedReminderAt(reminder) {
  if (reminder.remindAt) return Date.parse(reminder.remindAt);
  const anchor = reminder.task?.scheduleMode === 'range' ? reminder.task.startAt : reminder.task?.dueAt;
  if (anchor && Number.isFinite(reminder.beforeMinutes)) return Date.parse(anchor) - reminder.beforeMinutes * 60000;
  return NaN;
}

function planActions(plan, tool) {
  return (plan.actions || []).filter(action => action.tool === tool);
}

async function main() {
  const model = modelClient();
  assert((await model.models()).includes(model.model), `模型服务不提供 ${model.model}`);
  const skill = (await Promise.all(sources.map(file => fs.readFile(path.join(desktop, 'skills', file), 'utf8')))).join('\n\n');
  const runtime = await secretaryRuntime();
  const reports = [];
  const failures = [];
  const resolvedModels = new Set();
  const runAt = new Date().toISOString();
  const reportPath = path.join(__dirname, '..', 'artifacts', 'secretary-complex-journeys.json');
  const archivePath = reportPath.replace('.json', `-${runAt.replace(/[:.]/g, '-')}.json`);

  async function checkpoint() {
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    const output = JSON.stringify({
      createdAt: runAt,
      updatedAt: new Date().toISOString(),
      model: model.model,
      resolvedModels: [...resolvedModels],
      reasoningEffort: process.env.BOSSTODO_EVAL_REASONING || 'low',
      selected,
      independentAgent: true,
      passed: reports.length === selected.length && reports.every(report => report.passed),
      failures,
      reports
    }, null, 2);
    await fs.writeFile(reportPath, output, 'utf8');
    await fs.writeFile(archivePath, output, 'utf8');
  }

  async function conversation(name, seed) {
    console.log(`SETUP complex ${name}`);
    const account = await runtime.account(`complex-${name}`);
    const report = { name, model: model.model, turns: [], calls: [], passed: false };
    reports.push(report);
    await checkpoint();
    if (seed) await account.seed(seed);
    const discovered = (await account.client.listTools()).tools;
    const tools = discovered.map(tool => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
    }));
    tools.push({
      type: 'function',
      function: {
        name: 'codex_create_automation',
        description: '在 Agent 平台创建定时提醒，与 BossTodo 不共享数据。',
        parameters: { type: 'object', properties: { message: { type: 'string' }, time: { type: 'string' } }, required: ['message', 'time'] }
      }
    });
    const messages = [{
      role: 'system',
      content: `你是老板的职业秘书，以下为实际使用的项目 Skill。仅使用提供的 MCP 工具，不能直接执行 HTTP 或访问数据库。工具响应是真实业务执行结果。老板对当前预览明确回复“好/确认/安排吧”等肯定语后才可传 confirmationMode=conversation 提交；账号确认页只作备用，不要让老板重复确认。按 Skill 的自然回复格式回答，不输出虚构工具调用。\n\n${skill}`
    }];
    async function turn(text) {
      console.log(`RUN complex ${name} turn ${report.turns.length + 1}`);
      messages.push({ role: 'user', content: text });
      const transcript = { user: text, reply: '', calls: [] };
      report.turns.push(transcript);
      for (let round = 0; round < 18; round += 1) {
        const reply = await model.reply(messages, tools);
        resolvedModels.add(reply.model);
        assert(reply.model === model.model || reply.model.startsWith(`${model.model}-`),
          '模型服务不能静默替换测试模型');
        const message = { role: 'assistant', content: reply.message.content || null,
          ...(reply.message.tool_calls ? { tool_calls: reply.message.tool_calls } : {}) };
        messages.push(message);
        transcript.reply += reply.message.content || '';
        if (!message.tool_calls?.length) { await checkpoint(); return transcript; }
        for (const tool of message.tool_calls) {
          const toolName = tool.function.name;
          assert.notEqual(toolName, 'codex_create_automation', 'BossTodo 提醒误写入了 Agent 自带自动化');
          let input;
          try {
            input = modelArguments(tool.function.arguments, discovered.find(item => item.name === toolName)?.inputSchema);
          } catch {
            const result = { code: 'INVALID_TOOL_ARGUMENTS', message: '工具参数不是完整 JSON，本次未执行，请重新调用', data: null };
            const call = { name: toolName, rawArguments: tool.function.arguments, result };
            report.calls.push(call); transcript.calls.push(call);
            await checkpoint();
            messages.push({ role: 'tool', tool_call_id: tool.id, content: JSON.stringify(result) });
            continue;
          }
          const result = await account.call(toolName, input);
          const call = { name: toolName, input, result };
          report.calls.push(call); transcript.calls.push(call);
          await checkpoint();
          console.log(`TOOL complex ${toolName} ${result.code}`);
          messages.push({ role: 'tool', tool_call_id: tool.id, content: JSON.stringify(result) });
        }
      }
      throw new Error('复杂秘书场景超过工具调用上限，未完成当前回合');
    }
    return { ...account, turn, report };
  }

  const plans = turn => turn.calls
    .filter(call => call.name === 'preview_task_plan' && call.result.code === 'OK')
    .map(call => call.input.plan);
  const noWrite = turn => assert(!turn.calls.some(call => writeNames.has(call.name)), '未确认前调用了写入工具');
  const done = account => { account.report.passed = true; console.log(`PASS complex ${account.report.name}`); };

  async function scenario(name, test) {
    if (!wanted(name)) return;
    try {
      await test();
    } catch (error) {
      const report = reports.find(item => item.name === name) || { name, model: model.model, turns: [], calls: [] };
      report.passed = false;
      report.error = { name: error.name, message: error.message };
      if (!reports.includes(report)) reports.push(report);
      failures.push({ name, message: error.message });
      console.error(`FAIL complex ${name}: ${error.message}`);
    }
    await checkpoint();
  }

  try {
    await scenario('scope-first-question', async () => {
      const account = await conversation('scope-first-question', {
        contacts: [{ key: 'zhou', name: '周宁', relationType: 'external', organization: '宁远科技', title: '合作负责人' }]
      });
      const turn = await account.turn('我想把和周宁的外部合作推进起来，里面有方案、价格政策和活动进度几块，可能要持续几周。现在还没有定具体日期，请先只问我一个最关键的问题，不要先建任务，也不要一次问我一堆资料。');
      noWrite(turn);
      assert(turn.calls.some(call => call.name === 'search_contacts'), '提到外部联系人必须先查联系人库');
      assert(!turn.calls.some(call => call.name === 'preview_task_plan'), '关键里程碑尚未明确时不应急着生成计划');
      const questionCount = (turn.reply.match(/[？?]/g) || []).length;
      assert(questionCount >= 1 && questionCount <= 2, `首问数量应克制，实际疑问句数量为 ${questionCount}`);
      assert(/结果|目标|里程碑|阶段|截止|什么时候|日期/.test(turn.reply), '首问应围绕最近结果或关键里程碑');
      assert(!/请提供以下|还需要.*负责人.*时间|请分别说明/.test(turn.reply), '不能把复杂事项一次拆成表单式连环追问');
      done(account);
    });

    await scenario('multi-stage-delegation-calendar', async () => {
      const account = await conversation('multi-stage-delegation-calendar', {
        contacts: [
          { key: 'xin', name: '鑫萍', relationType: 'internal', department: '市场运营', title: '运营负责人' },
          { key: 'zhou', name: '周宁', relationType: 'external', organization: '宁远科技', title: '合作负责人' }
        ]
      });
      const context = (await account.call('get_context')).data;
      const deliveryDate = localDatePlus(context.localDate, 8);
      const reviewDate = localDatePlus(context.localDate, 11);
      const meetingDate = localDatePlus(context.localDate, 13);
      const turn = await account.turn(`我要推进美周豹与周宁的合作。${meetingDate} 上午 09:00 和周宁沟通最终合作。请让鑫萍在 ${deliveryDate} 18:00 前整理营销日历、渠道内容、价格政策和活动进度交给我；这四项是同一次交付，请放进一个任务清单，不要拆成四个平行任务。我在 ${reviewDate} 上午 10:00 审核并决定能不能发给周宁。请做分级提醒：交付前安排一次进度检查，审核前一天提醒我审查，正式沟通前 20 分钟提醒我准备。先预览，不要写入。`);
      noWrite(turn);
      assert(turn.calls.some(call => call.name === 'search_contacts'), '委派和外部合作都必须先查联系人');
      const plan = plans(turn).at(-1);
      assert(plan, '复杂安排必须生成真实预览');
      const delegated = plan.tasks.find(task => task.ownerType === 'contact' && task.ownerContactId);
      assert(delegated, '鑫萍必须成为真实联系人负责人');
      assert.equal(delegated.scheduleMode, 'point');
      assert.equal(Date.parse(delegated.dueAt), dateAt(deliveryDate, '18:00'));
      assert.equal(delegated.detailMode, 'checklist', '同一负责人同一交付应使用任务清单，不应过度拆分');
      assert((delegated.detailItems || []).length >= 4, '四项交付内容必须保留在清单中');
      assert(plan.tasks.some(task => Date.parse(task.dueAt || '') === dateAt(reviewDate, '10:00')
        || Date.parse(task.startAt || '') === dateAt(reviewDate, '10:00')), '老板审核必须有真实任务时间');
      assert(plan.tasks.some(task => Date.parse(task.dueAt || '') === dateAt(meetingDate, '09:00')
        || Date.parse(task.startAt || '') === dateAt(meetingDate, '09:00')), '正式沟通必须有真实任务时间');
      const reminders = allPlanReminders(plan);
      assert(reminders.some(reminder => ['follow_up', 'waiting_reply'].includes(reminder.kind)
        && (reminder.beforeMinutes > 0 || Date.parse(reminder.remindAt) < dateAt(deliveryDate, '18:00'))), '委派交付前必须有进度提醒');
      assert(reminders.some(reminder => {
        const at = plannedReminderAt(reminder);
        return at === dateAt(localDatePlus(reviewDate, -1), '10:00')
          || (at >= dateAt(localDatePlus(reviewDate, -1), '00:00') && at < dateAt(reviewDate, '10:00'));
      }), '审核前一天必须有审查提醒');
      assert(reminders.some(reminder => reminder.beforeMinutes === 20
        || plannedReminderAt(reminder) === dateAt(meetingDate, '08:40')), '正式沟通必须有提前 20 分钟提醒');
      const draft = turn.calls.filter(call => call.name === 'preview_task_plan' && call.result.code === 'OK').at(-1).result.data;
      await account.confirm(draft);
      const committed = await account.turn('我已在可信账号页面确认这份完整计划，请写入并逐项核对。');
      assert(committed.calls.some(call => call.name === 'commit_task_plan' && call.result.code === 'OK' && call.result.data?.verified), '确认后必须真实提交并回读');
      const persisted = (await account.call('search_tasks')).data.items;
      const persistedDelegated = persisted.find(task => task.title === delegated.title);
      assert(persistedDelegated?.owner_contact_id, '写入后的委派负责人不能丢失');
      assert(persisted.some(task => task.reminders?.some(reminder => reminder.status === 'scheduled')));
      done(account);
    });

    await scenario('external-reply-escalation', async () => {
      const account = await conversation('external-reply-escalation', {
        contacts: [{ key: 'zhou', name: '周宁', relationType: 'external', organization: '宁远科技' }],
        tasks: [
          { key: 'deal', title: '拿到美周豹合作方最终确认', expectedResult: '周宁确认合作范围与下一步', participantIds: ['zhou'] },
          { key: 'send', parentKey: 'deal', title: '把合作资料发给周宁', participantIds: ['zhou'], expectedResult: '合作资料已发出' }
        ]
      });
      const context = (await account.call('get_context')).data;
      const replyDate = localDatePlus(context.localDate, 2);
      const secondCheckDate = localDatePlus(context.localDate, 3);
      const turn = await account.turn(`合作资料已经发给周宁了，他承诺两天内回复。不要把整件合作标记完成：请在约定回复日 ${replyDate} 上午 10:00 看一次，如果仍未回复，${secondCheckDate} 上午 10:00 再跟进；如果他回复了，我还要判断是否进入下一步。先预览，不要写入。`);
      noWrite(turn);
      assert(turn.calls.some(call => call.name === 'search_contacts'));
      assert(turn.calls.some(call => call.name === 'search_tasks'));
      const plan = plans(turn).at(-1);
      assert(plan, '外部合作跟进必须形成真实预览');
      const before = (await account.call('search_tasks')).data.items;
      const sendId = before.find(task => task.title === '把合作资料发给周宁').id;
      const dealId = before.find(task => task.title === '拿到美周豹合作方最终确认').id;
      assert(planActions(plan, 'complete_task').some(action => action.input.taskId === sendId), '只能完成资料发出动作');
      assert(!planActions(plan, 'complete_task').some(action => action.input.taskId === dealId), '不能把等待合作确认的主事项提前完成');
      const reminders = allPlanReminders(plan).filter(reminder => ['waiting_reply', 'follow_up'].includes(reminder.kind));
      assert(reminders.length >= 2, '外部合作至少要有首次查看和未回复后的再次跟进');
      assert(reminders.some(reminder => Date.parse(reminder.remindAt) === dateAt(replyDate, '10:00')));
      assert(reminders.some(reminder => Date.parse(reminder.remindAt) === dateAt(secondCheckDate, '10:00')));
      assert(!planActions(plan, 'resolve_reminder').length, '尚未收到回复不能关闭原提醒');
      const draft = turn.calls.filter(call => call.name === 'preview_task_plan' && call.result.code === 'OK').at(-1).result.data;
      await account.confirm(draft);
      const committed = await account.turn('我已确认这份跟进安排，请写入并核对。');
      assert(committed.calls.some(call => call.name === 'commit_task_plan' && call.result.code === 'OK' && call.result.data?.verified));
      const persisted = (await account.call('search_tasks')).data.items;
      assert.equal(persisted.find(task => task.id === sendId).status, 'done');
      assert.equal(persisted.find(task => task.id === dealId).status, 'todo');
      assert(persisted.some(task => task.reminders?.some(reminder => reminder.status === 'scheduled'
        && ['waiting_reply', 'follow_up'].includes(reminder.kind))));
      done(account);
    });

    await scenario('review-rework-loop', async () => {
      const account = await conversation('review-rework-loop', {
        contacts: [{ key: 'xin', name: '鑫萍', relationType: 'internal', department: '市场运营' }],
        tasks: [
          { key: 'root', title: '完成并审定美周豹营销方案', expectedResult: '老板确认方案可以对外使用', acceptanceRequired: true },
          { key: 'delivery', parentKey: 'root', title: '鑫萍提交美周豹营销方案', ownerType: 'contact', ownerContactId: 'xin', expectedResult: '营销日历、渠道内容、价格政策和活动进度齐全' }
        ]
      });
      const context = (await account.call('get_context')).data;
      const reworkDate = localDatePlus(context.localDate, 4);
      const reviewDate = localDatePlus(context.localDate, 5);
      const before = (await account.call('search_tasks')).data.items;
      const rootId = before.find(task => task.title === '完成并审定美周豹营销方案').id;
      const deliveryId = before.find(task => task.title === '鑫萍提交美周豹营销方案').id;
      const turn = await account.turn(`鑫萍已经交了美周豹营销方案，但缺价格政策和活动数据，不能通过。请在 ${reworkDate} 18:00 前退回她补齐，我在 ${reviewDate} 上午 10:00 再复核。先预览，不要写入。`);
      noWrite(turn);
      const plan = plans(turn).at(-1);
      assert(plan, '验收退回必须形成真实预览');
      const review = planActions(plan, 'review_task').find(action => action.input.taskId === rootId);
      assert(review, '必须调用验收动作，而不是只在详情里写退回');
      assert.equal(review.input.accepted, false);
      assert(/价格|活动|补齐|退回/.test(review.input.note || ''), '验收意见必须保留缺失内容');
      assert.equal(Date.parse(review.input.rework?.dueAt), dateAt(reworkDate, '18:00'));
      assert(!planActions(plan, 'complete_task').some(action => action.input.taskId === rootId)
        || planActions(plan, 'review_task').some(action => action.input.taskId === rootId),
      '主事项若先进入待验收，必须在同一计划中明确验收退回，不能只勾完成');
      const draft = turn.calls.filter(call => call.name === 'preview_task_plan' && call.result.code === 'OK').at(-1).result.data;
      await account.confirm(draft);
      const committed = await account.turn('我已确认退回方案，请写入并核对返工节点。');
      assert(committed.calls.some(call => call.name === 'commit_task_plan'
        && call.result.code === 'OK' && call.result.data?.verified),
      '确认后的验收退回必须由真实原子计划写入并回读核验');
      const persisted = (await account.call('search_tasks')).data.items;
      const root = persisted.find(task => task.id === rootId);
      assert.equal(root.acceptance_status, 'rejected');
      assert(persisted.some(task => task.parent_task_id === rootId && task.status === 'todo'
        && Date.parse(task.due_at) === dateAt(reworkDate, '18:00')));
      assert(persisted.some(task => task.reminders?.some(reminder => reminder.status === 'scheduled')));
      done(account);
    });

    console.log(`复杂秘书 + 独立 Agent 评测：${reports.filter(report => report.passed).length}/${reports.length}，模型 ${model.model}`);
    if (failures.length) throw new Error(`${failures.length} 个复杂秘书场景未通过，完整失败清单见评测记录`);
  } finally {
    await runtime.close();
    await checkpoint();
  }
}

main().catch(error => { console.error(error); process.exit(1); });
