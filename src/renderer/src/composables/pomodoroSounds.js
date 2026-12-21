import waves from '@/assets/ambient-waves.ogg'
import clock from '@/assets/ambient-clock.ogg'

// Public domain recordings from Wikimedia Commons. Transcoded to audio-only Vorbis.
// Dsw4: File:Waves.ogg. Natalie (PDSounds): File:Clock_ticking.ogg.
const bundled = file => new URL(file, document.baseURI).href
export const sounds = [
  { id: 'none', label: '不播放' },
  { id: 'waves', label: '海浪', src: waves },
  { id: 'clock', label: '时钟滴答', src: clock },
  { id: 'bell', label: '轻铃声', src: bundled('bellding-254774.mp3') },
  { id: 'chime', label: '清脆提示音', src: bundled('ding-126626.mp3') },
  { id: 'bubble', label: '气泡声', src: bundled('bubblepop-254773.mp3') },
  { id: 'soft-ding', label: '柔和叮声', src: bundled('ding-1-14705.mp3') },
  { id: 'bell-chord', label: '和弦铃声', src: bundled('bell-chord1-83260.mp3') },
  { id: 'metal', label: '金属回响', src: bundled('metal-clang-284809.mp3') }
]
