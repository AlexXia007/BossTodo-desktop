<template><audio ref="player" loop @error="reportError" /></template>

<script setup>
import { computed, ref, watch } from 'vue'
import { usePomodoro } from '@/composables/usePomodoro'
import { sounds } from '@/composables/pomodoroSounds'

const { state, action } = usePomodoro()
const player = ref(null)
const source = computed(() => {
  if (!state.previewing && !(state.running && state.phase === 'focus')) return ''
  return sounds.find(sound => sound.id === state.settings.ambientSound)?.src || ''
})

function reportError() {
  if (source.value) void action('audioFailed')
}

watch([player, source, () => state.previewing], async ([element, src], _, onCleanup) => {
  if (!element) return
  element.pause()
  if (!src) return
  let current = true
  onCleanup(() => { current = false })
  element.src = src
  element.volume = state.settings.ambientVolume / 100
  try { await element.play() } catch { if (current) reportError() }
})
watch(() => state.settings.ambientVolume, value => {
  if (player.value) player.value.volume = value / 100
})
</script>
