const assert = require('assert')
const PomodoroService = require('../src/main/pomodoro-service')

const config = {
  pomodoro: {
    focusMinutes: 1,
    shortBreakMinutes: 1,
    longBreakMinutes: 2,
    longBreakEvery: 4,
    autoStartNext: false,
    autoBreak: false,
    ambientSound: 'none',
    ambientVolume: 35
  }
}

const service = new PomodoroService({
  windowManager: {
    getConfig: () => config,
    updateConfig: (key, value) => { config[key] = value },
    applyPomodoroDisplay: () => {}
  },
  broadcast: () => {}
})

service.updateSettings({ focusMinutes: 1, shortBreakMinutes: 1 })
service.setClock('pomodoro')
service.start()
service.remaining = 1
service.tick()
assert.equal(service.running, false)
assert.equal(service.prompt && service.prompt.type, 'restAfterFocus')
assert.ok(service.prompt.title)
assert.ok(service.prompt.message)

service.startBreak()
assert.equal(service.phase, 'shortBreak')
assert.equal(service.running, true)

service.remaining = 1
service.tick()
assert.equal(service.prompt && service.prompt.type, 'focusAfterBreak')

service.startFocus()
assert.equal(service.phase, 'focus')
assert.equal(service.running, true)

service.setClock('stopwatch')
assert.equal(service.prompt && service.prompt.type, 'switchClock')
service.dismissPrompt()
assert.equal(service.clock, 'pomodoro')
service.setClock('stopwatch', true)
service.start()
service.tick()
service.tick()
assert.equal(service.clock, 'stopwatch')
assert.equal(service.elapsed, 2)
assert.equal(service.snapshot().label, '00:02')

service.exit()
console.log('pomodoro cycle smoke ok')
