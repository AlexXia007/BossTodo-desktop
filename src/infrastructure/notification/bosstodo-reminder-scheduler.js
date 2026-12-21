const schedule = require('node-schedule');

class BossTodoReminderScheduler {
  constructor(repository, onReminder, { isBlocked = () => false, isCloudAuthoritative = () => false } = {}) {
    this.repository = repository;
    this.onReminder = onReminder;
    this.isBlocked = isBlocked;
    this.isCloudAuthoritative = isCloudAuthoritative;
    this.jobs = new Map();
    this.firing = new Set();
    this.generation = 0;
  }

  async deliveryState(cloudDelivery = false) {
    if (this.isBlocked()) return { allowed: false, reason: 'signed_out' };
    if (!cloudDelivery && this.isCloudAuthoritative()) return { allowed:false, reason:'cloud_delivery' };
    return this.repository.sync?.reminderDeliveryState
      ? this.repository.sync.reminderDeliveryState() : { allowed: true, reason: 'local' };
  }

  async presentationState() {
    return { ...await this.deliveryState(true), source: this.isCloudAuthoritative() ? 'cloud' : 'local' };
  }

  async refresh() {
    if (!(await this.deliveryState()).allowed) {
      this.clear();
      return 0;
    }
    const generation = this.generation;
    const reminders = await this.repository.listScheduledReminders();
    if (generation !== this.generation) return 0;
    const scheduledIds = new Set(reminders.map((reminder) => reminder.id));
    for (const [id, entry] of this.jobs) {
      if (scheduledIds.has(id)) continue;
      entry.cancel();
      this.jobs.delete(id);
    }

    const now = Date.now();
    for (const reminder of reminders) {
      const at = new Date(reminder.remind_at);
      if (Number.isNaN(at.getTime())) continue;
      if (this.firing.has(reminder.id)) continue;

      const current = this.jobs.get(reminder.id);
      if (current?.remindAt === at.getTime()) continue;
      if (current) current.cancel();

      const run = () => {
        this.fire(reminder).catch((error) => console.error('[BossTodo reminder]', error));
      };
      if (at.getTime() <= now) {
        const timeout = setTimeout(run, 0);
        this.jobs.set(reminder.id, {
          remindAt: at.getTime(),
          cancel: () => clearTimeout(timeout)
        });
        continue;
      }
      const job = schedule.scheduleJob(at, run);
      if (job) {
        this.jobs.set(reminder.id, {
          remindAt: at.getTime(),
          cancel: () => job.cancel()
        });
      }
    }
    return reminders.length;
  }

  async fire(reminder, {cloud = false} = {}) {
    if (this.firing.has(reminder.id)) return false;
    this.firing.add(reminder.id);
    this.jobs.get(reminder.id)?.cancel();
    this.jobs.delete(reminder.id);
    const generation = this.generation;
    try {
      const deliver = async () => {
        if (!(await this.deliveryState(cloud)).allowed) return false;
        const current = await this.repository.getReminder(reminder.id);
        if (generation !== this.generation || !current || current.status !== 'scheduled'
          || current.remindAt !== reminder.remind_at) return false;
        await this.repository.updateReminder(reminder.id, {
          status: 'fired',
          firedAt: new Date().toISOString()
        });
        await this.repository.appendEvent(reminder.task_id, 'reminder_fired', '提醒已触发', {
          reminderId: reminder.id,
          remindAt: reminder.remind_at
        });
        return true;
      };
      const delivered = this.repository.transaction
        ? await this.repository.transaction(deliver)
        : await deliver();
      if (delivered && generation === this.generation && (await this.deliveryState(cloud)).allowed) {
        await this.onReminder?.(await this.toPayload(reminder));
      }
      return delivered;
    } finally {
      this.firing.delete(reminder.id);
    }
  }

  async restoreFired({ cloud = false } = {}) {
    if (!(await this.deliveryState(cloud)).allowed) return 0;
    const generation = this.generation;
    const reminders = await this.repository.listFiredReminders();
    for (const reminder of reminders) {
      if (generation !== this.generation || !(await this.deliveryState(cloud)).allowed) return 0;
      await this.onReminder?.(await this.toPayload(reminder));
    }
    return reminders.length;
  }

  async toPayload(reminder) {
    const task = await this.repository.getTask(reminder.task_id, { includeDeleted: true });
    return {
      id: reminder.id,
      taskId: reminder.task_id,
      title: reminder.title,
      taskStatus: reminder.task_status,
      ownerType: reminder.owner_type,
      ownerContactId: reminder.owner_contact_id,
      ownerName: reminder.owner_name || (reminder.owner_type === 'boss' ? '老板' : ''),
      participants: task?.participants || [],
      expectedResult: reminder.expected_result,
      remindAt: reminder.remind_at,
      kind: reminder.kind || 'do',
      message: reminder.message || '',
      reason: reminder.reason || '',
      nextAction: reminder.next_action || '',
      suggestedFollowups: this.parseJson(reminder.suggested_followups, []),
      interactionState: this.parseJson(reminder.interaction_state, {})
    };
  }

  parseJson(value, fallback) {
    if (!value) return fallback;
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  clear() {
    this.generation += 1;
    for (const entry of this.jobs.values()) entry.cancel();
    this.jobs.clear();
  }
}

module.exports = BossTodoReminderScheduler;
