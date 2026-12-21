const assert = require('node:assert/strict');
const BossTodoReminderScheduler = require('../src/infrastructure/notification/bosstodo-reminder-scheduler');

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function main() {
  const reminder = {
    id: 'reminder-due-once',
    task_id: 'task-1',
    remind_at: new Date(Date.now() - 1_000).toISOString(),
    title: '检查费用明细',
    status: 'scheduled'
  };
  const state = new Map([[reminder.id, { ...reminder }]]);
  const fired = [];
  const repository = {
    async listScheduledReminders() {
      return [...state.values()].filter((item) => item.status === 'scheduled');
    },
    async getReminder(id) {
      const item = state.get(id);
      return item ? { ...item, remindAt: item.remind_at } : null;
    },
    async updateReminder(id, patch) {
      const current = state.get(id);
      state.set(id, {
        ...current,
        ...patch,
        fired_at: patch.firedAt ?? current.fired_at
      });
    },
    async appendEvent() {},
    async getTask() {
      return { participants: [] };
    }
  };

  const scheduler = new BossTodoReminderScheduler(repository, async (payload) => {
    fired.push(payload.id);
  });

  await Promise.all([scheduler.refresh(), scheduler.refresh(), scheduler.refresh()]);
  await wait(60);

  assert.deepEqual(fired, [reminder.id], '连续刷新调度器时，同一个到期提醒只能弹出一次');
  assert.equal(state.get(reminder.id).status, 'fired');
  scheduler.clear();

  console.log(JSON.stringify({
    passed: 2,
    checks: [
      '连续刷新不会重复触发同一个到期提醒',
      '提醒触发后会可靠写入 fired 状态'
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
