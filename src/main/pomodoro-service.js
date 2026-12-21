const DEFAULT_SETTINGS = {
  focusMinutes: 50,
  shortBreakMinutes: 2,
  longBreakMinutes: 20,
  longBreakEvery: 4,
  autoStartNext: false,
  autoBreak: false,
  ambientSound: 'waves',
  ambientVolume: 35
};

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

class PomodoroService {
  constructor({ windowManager, broadcast }) {
    this.windowManager = windowManager;
    this.broadcast = broadcast;
    this.timer = null;
    this.resetState();
  }

  resetState() {
    this.stopPreview();
    this.audioError = '';
    this.clock = 'pomodoro';
    this.phase = 'idle';
    this.running = false;
    this.remaining = this.focusSeconds();
    this.elapsed = 0;
    this.completedCount = 0;
    this.taskId = null;
    this.display = 'normal';
    this.prompt = null;
    this.clearTimer();
  }

  settings() {
    const stored = this.windowManager?.getConfig()?.pomodoro || {};
    return {
      focusMinutes: clampInt(stored.focusMinutes, 1, 180, DEFAULT_SETTINGS.focusMinutes),
      shortBreakMinutes: clampInt(stored.shortBreakMinutes, 1, 60, DEFAULT_SETTINGS.shortBreakMinutes),
      longBreakMinutes: clampInt(stored.longBreakMinutes, 1, 60, DEFAULT_SETTINGS.longBreakMinutes),
      longBreakEvery: clampInt(stored.longBreakEvery, 1, 12, DEFAULT_SETTINGS.longBreakEvery),
      autoStartNext: Boolean(stored.autoStartNext),
      autoBreak: Boolean(stored.autoBreak),
      ambientSound: typeof stored.ambientSound === 'string' ? stored.ambientSound : DEFAULT_SETTINGS.ambientSound,
      ambientVolume: clampInt(stored.ambientVolume, 0, 100, DEFAULT_SETTINGS.ambientVolume)
    };
  }

  focusSeconds() {
    return this.settings().focusMinutes * 60;
  }

  breakKind() {
    const every = this.settings().longBreakEvery;
    return this.completedCount > 0 && this.completedCount % every === 0 ? 'longBreak' : 'shortBreak';
  }

  breakSeconds(kind = this.breakKind()) {
    const settings = this.settings();
    return (kind === 'longBreak' ? settings.longBreakMinutes : settings.shortBreakMinutes) * 60;
  }

  snapshot() {
    const settings = this.settings();
    const displaySeconds = this.clock === 'stopwatch' ? this.elapsed : this.remaining;
    return {
      clock: this.clock,
      phase: this.phase,
      running: this.running,
      remaining: this.remaining,
      elapsed: this.elapsed,
      displaySeconds,
      label: formatClock(displaySeconds),
      completedCount: this.completedCount,
      taskId: this.taskId,
      display: this.display,
      prompt: this.prompt,
      previewing: Boolean(this.previewTimer),
      audioError: this.audioError,
      settings,
      progress: this.clock === 'stopwatch'
        ? 0
        : this.phase === 'idle'
          ? 0
          : 1 - (this.remaining / Math.max(1, this.phase === 'focus' ? this.focusSeconds() : this.breakSeconds(this.phase)))
    };
  }

  emit() {
    const snapshot = this.snapshot();
    this.windowManager?.applyPomodoroDisplay?.(snapshot);
    this.broadcast?.('bosstodo:pomodoro', snapshot);
    return snapshot;
  }

  clearTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
  }

  tick() {
    if (!this.running) return;
    if (this.clock === 'stopwatch') {
      this.elapsed += 1;
      this.emit();
      return;
    }
    this.remaining = Math.max(0, this.remaining - 1);
    if (this.remaining <= 0) {
      this.running = false;
      this.clearTimer();
      this.onCountdownEnd();
    }
    this.emit();
  }

  onCountdownEnd() {
    if (this.phase === 'focus') {
      this.completedCount += 1;
      if (this.settings().autoBreak) {
        this.notifyPhaseChange('break', this.breakKind());
        this.startBreak();
        return;
      }
      const kind = this.breakKind();
      const minutes = kind === 'longBreak' ? this.settings().longBreakMinutes : this.settings().shortBreakMinutes;
      this.prompt = {
        type: 'restAfterFocus',
        kind,
        minutes,
        title: '你刚收获了一个番茄',
        message: `休息 ${minutes} 分钟吧`
      };
      this.notifyPhaseChange('break', kind);
      return;
    }
    if (this.settings().autoStartNext) {
      this.notifyPhaseChange('focus');
      this.startFocus();
      return;
    }
    this.prompt = {
      type: 'focusAfterBreak',
      title: '休息结束',
      message: '开始下一个番茄？'
    };
    this.notifyPhaseChange('focus');
  }

  notifyPhaseChange(nextPhase, kind = '') {
    this.broadcast?.('bosstodo:pomodoro-alert', {
      type: nextPhase === 'break' ? 'breakStarted' : 'focusReady',
      kind,
      title: nextPhase === 'break' ? '番茄完成，休息一下' : '休息结束，准备开始',
      message: nextPhase === 'break'
        ? `${kind === 'longBreak' ? '长休息' : '短休息'}已经开始`
        : '要开始下一个番茄吗？',
      taskId: this.taskId
    });
  }

  setClock(clock, confirmed = false) {
    const nextClock = clock === 'stopwatch' ? 'stopwatch' : 'pomodoro';
    if (nextClock === this.clock) return this.emit();
    if ((this.running || this.elapsed > 0 || (this.clock === 'pomodoro' && this.phase !== 'idle')) && !confirmed) {
      this.prompt = {
        type: 'switchClock',
        nextClock,
        title: '要切换计时方式吗？',
        message: '当前计时会被结束，已经经过的时间不会保留。'
      };
      return this.emit();
    }
    this.clock = clock === 'stopwatch' ? 'stopwatch' : 'pomodoro';
    this.phase = 'idle';
    this.running = false;
    this.prompt = null;
    this.elapsed = 0;
    this.remaining = this.focusSeconds();
    this.clearTimer();
    return this.emit();
  }

  start(payload = {}) {
    if (payload.taskId) this.taskId = payload.taskId;
    this.prompt = null;
    if (this.clock === 'stopwatch') {
      this.phase = 'focus';
      this.running = true;
      this.ensureTimer();
      return this.emit();
    }
    if (this.phase === 'idle' || this.remaining <= 0) {
      this.phase = 'focus';
      this.remaining = this.focusSeconds();
    }
    this.running = true;
    this.ensureTimer();
    return this.emit();
  }

  pause() {
    this.running = false;
    this.clearTimer();
    return this.emit();
  }

  toggle(payload = {}) {
    return this.running ? this.pause() : this.start(payload);
  }

  reset() {
    this.running = false;
    this.prompt = null;
    this.elapsed = 0;
    this.phase = 'idle';
    this.remaining = this.focusSeconds();
    this.clearTimer();
    if (this.display === 'immersive') this.display = 'normal';
    return this.emit();
  }

  exit() {
    this.resetState();
    this.display = 'normal';
    return this.emit();
  }

  startBreak(kind) {
    const nextKind = kind || this.breakKind();
    this.prompt = null;
    this.clock = 'pomodoro';
    this.phase = nextKind;
    this.remaining = this.breakSeconds(nextKind);
    this.running = true;
    this.ensureTimer();
    return this.emit();
  }

  skipBreak() {
    this.prompt = null;
    return this.startFocus();
  }

  dismissPrompt() {
    this.prompt = null;
    return this.emit();
  }

  startFocus() {
    this.prompt = null;
    this.clock = 'pomodoro';
    this.phase = 'focus';
    this.remaining = this.focusSeconds();
    this.running = true;
    this.ensureTimer();
    return this.emit();
  }

  setDisplay(display) {
    if (!['normal', 'immersive', 'mini'].includes(display)) display = 'normal';
    this.display = display;
    return this.emit();
  }

  updateSettings(patch = {}) {
    if (Object.hasOwn(patch, 'ambientSound')) {
      this.stopPreview();
      this.audioError = '';
    }
    const current = this.settings();
    const next = {
      ...current,
      ...patch,
      focusMinutes: clampInt(patch.focusMinutes ?? current.focusMinutes, 1, 180, current.focusMinutes),
      shortBreakMinutes: clampInt(patch.shortBreakMinutes ?? current.shortBreakMinutes, 1, 60, current.shortBreakMinutes),
      longBreakMinutes: clampInt(patch.longBreakMinutes ?? current.longBreakMinutes, 1, 60, current.longBreakMinutes),
      longBreakEvery: clampInt(patch.longBreakEvery ?? current.longBreakEvery, 1, 12, current.longBreakEvery),
      autoStartNext: patch.autoStartNext != null ? Boolean(patch.autoStartNext) : current.autoStartNext,
      autoBreak: patch.autoBreak != null ? Boolean(patch.autoBreak) : current.autoBreak,
      ambientSound: typeof patch.ambientSound === 'string' ? patch.ambientSound : current.ambientSound,
      ambientVolume: clampInt(patch.ambientVolume ?? current.ambientVolume, 0, 100, current.ambientVolume)
    };
    this.windowManager.updateConfig('pomodoro', next);
    if (!this.running && this.phase === 'idle' && this.clock === 'pomodoro') {
      this.remaining = next.focusMinutes * 60;
    }
    return this.emit();
  }

  setTask(taskId) {
    this.taskId = taskId || null;
    return this.emit();
  }

  stopPreview() {
    clearTimeout(this.previewTimer);
    this.previewTimer = null;
  }

  preview() {
    this.audioError = '';
    this.stopPreview();
    this.previewTimer = setTimeout(() => {
      this.stopPreview();
      this.emit();
    }, 8000);
    return this.emit();
  }

  action(name, payload = {}) {
    const actions = {
      preview: () => this.preview(),
      stopPreview: () => { this.stopPreview(); return this.emit(); },
      audioFailed: () => {
        this.stopPreview();
        this.audioError = '背景声未能播放，请重新试听或检查音频输出设备。';
        return this.emit();
      },
      start: () => this.start(payload),
      pause: () => this.pause(),
      toggle: () => this.toggle(payload),
      reset: () => this.reset(),
      exit: () => this.exit(),
      setClock: () => this.setClock(payload.clock, payload.confirmed === true),
      startBreak: () => this.startBreak(payload.kind),
      skipBreak: () => this.skipBreak(),
      startFocus: () => this.startFocus(),
      dismissPrompt: () => this.dismissPrompt(),
      setDisplay: () => this.setDisplay(payload.display),
      updateSettings: () => this.updateSettings(payload),
      setTask: () => this.setTask(payload.taskId)
    };
    const handler = actions[name];
    if (!handler) throw new Error(`未知番茄动作：${name}`);
    return handler();
  }
}

module.exports = PomodoroService;
