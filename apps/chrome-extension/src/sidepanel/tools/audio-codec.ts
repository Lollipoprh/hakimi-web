// 音频预处理：把后台下载的任意受支持格式转成模型能接受的 payload。
// OpenAI 兼容协议的 input_audio 只接受 wav / mp3，因此原始 wav/mp3 直接透传，
// 其余格式（m4a / ogg / flac）用 Web Audio 解码后重编码为 16kHz 单声道 16-bit PCM WAV。

export const MAX_AUDIO_DURATION_SEC = 120

export interface EncodedAudio {
  /** 纯 base64，无 data: 前缀 */
  data: string
  format: 'wav' | 'mp3'
  /** 解码后得到的时长；未解码时无法得知，为 undefined */
  durationSec?: number
}

export async function prepareAudioForModel(
  base64: string,
  mimeType: string,
): Promise<EncodedAudio> {
  if (mimeType === 'audio/wav') return { data: base64, format: 'wav' }
  if (mimeType === 'audio/mpeg') return { data: base64, format: 'mp3' }

  const bytes = base64ToBytes(base64)
  const AudioContextCtor = globalThis.AudioContext
  if (!AudioContextCtor) {
    throw new Error('当前环境不支持音频解码，请改用 WAV / MP3')
  }

  const context = new AudioContextCtor()
  try {
    const decoded = await context.decodeAudioData(bytes.buffer.slice(0) as ArrayBuffer)
    if (decoded.duration > MAX_AUDIO_DURATION_SEC) {
      throw new Error(`音频过长（${Math.round(decoded.duration)} 秒），上限 ${MAX_AUDIO_DURATION_SEC} 秒`)
    }
    const mono = mixToMono(decoded)
    const samples = resample(mono, decoded.sampleRate, 16_000)
    const wav = encodeWav16(samples, 16_000)
    return {
      data: bytesToBase64(new Uint8Array(wav)),
      format: 'wav',
      durationSec: decoded.duration,
    }
  } finally {
    await context.close().catch(() => {})
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** 多声道平均混缩为单声道 */
function mixToMono(buffer: AudioBuffer): Float32Array {
  const length = buffer.length
  if (buffer.numberOfChannels === 1) {
    return buffer.getChannelData(0).slice()
  }
  const mixed = new Float32Array(length)
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < length; i += 1) mixed[i] += data[i] / buffer.numberOfChannels
  }
  return mixed
}

/** 线性插值重采样；语音识别场景足够，避免引入第三方依赖 */
function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input
  const ratio = fromRate / toRate
  const outputLength = Math.floor(input.length / ratio)
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio
    const index = Math.floor(position)
    const fraction = position - index
    const next = index + 1 < input.length ? input[index + 1] : input[index]
    output[i] = input[index] * (1 - fraction) + next * fraction
  }
  return output
}

/** 生成 44 字节 WAV 头 + 16-bit PCM 数据 */
function encodeWav16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // PCM 子块大小
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // 单声道
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true) // byte rate
  view.setUint16(32, bytesPerSample, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }
  return buffer
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
}
