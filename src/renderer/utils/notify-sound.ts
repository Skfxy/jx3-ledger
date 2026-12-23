/**
 * 自动记账成功提示音。
 *
 * 用 Web Audio 现场合成两声柔和的上行音，不依赖外置音频文件，也不受 Windows
 * 系统通知声音 / 专注助手静音影响；窗口隐藏在托盘时由 backgroundThrottling: false
 * 保持可播放。首次播放即播，不需要用户先点击页面（autoplayPolicy 已在窗口侧放开）。
 */

let audioContext: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (audioContext && audioContext.state !== 'closed') return audioContext
  try {
    const Constructor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Constructor) return null
    audioContext = new Constructor()
    return audioContext
  } catch (error) {
    console.warn('[notify-sound] 无法创建音频上下文:', error)
    return null
  }
}

function scheduleChime(ctx: AudioContext): void {
  const master = ctx.createGain()
  master.gain.value = 0.16
  master.connect(ctx.destination)

  const notes = [
    { freq: 880, offset: 0, duration: 0.24 },
    { freq: 1318.51, offset: 0.16, duration: 0.42 }
  ]

  for (const note of notes) {
    const startAt = ctx.currentTime + 0.02 + note.offset
    const endAt = startAt + note.duration

    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(note.freq, startAt)
    gain.gain.setValueAtTime(0.0001, startAt)
    gain.gain.exponentialRampToValueAtTime(0.55, startAt + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, endAt)
    osc.connect(gain)
    gain.connect(master)
    osc.start(startAt)
    osc.stop(endAt + 0.05)

    // 叠一层很轻的高八度泛音，听感更像清脆的提示铃
    const harmonic = ctx.createOscillator()
    const harmonicGain = ctx.createGain()
    harmonic.type = 'triangle'
    harmonic.frequency.setValueAtTime(note.freq * 2, startAt)
    harmonicGain.gain.setValueAtTime(0.0001, startAt)
    harmonicGain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.012)
    harmonicGain.gain.exponentialRampToValueAtTime(0.0001, startAt + note.duration * 0.8)
    harmonic.connect(harmonicGain)
    harmonicGain.connect(master)
    harmonic.start(startAt)
    harmonic.stop(endAt + 0.05)
  }
}

export function playAutoRecordedSound(): void {
  const ctx = getAudioContext()
  if (!ctx) return
  try {
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => scheduleChime(ctx))
        .catch((error: unknown) => console.warn('[notify-sound] 恢复音频上下文失败:', error))
      return
    }
    scheduleChime(ctx)
  } catch (error) {
    console.warn('[notify-sound] 播放提示音失败:', error)
  }
}