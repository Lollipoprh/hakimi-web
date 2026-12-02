// 目标地址的风险判定（纯函数，不依赖 chrome.* 与 DOM）。
// Service Worker 用它做校验，Side Panel 用它给确认条加内网/非常规端口提示。

/** 私网、回环、链路本地等不应被页面随意指向的地址段 */
const PRIVATE_IPV4_RANGES: ReadonlyArray<{ base: number; mask: number }> = [
  { base: ipv4ToInt('127.0.0.0'), mask: 8 },
  { base: ipv4ToInt('10.0.0.0'), mask: 8 },
  { base: ipv4ToInt('172.16.0.0'), mask: 12 },
  { base: ipv4ToInt('192.168.0.0'), mask: 16 },
  { base: ipv4ToInt('169.254.0.0'), mask: 16 },
  { base: ipv4ToInt('0.0.0.0'), mask: 8 },
]

function ipv4ToInt(value: string): number {
  const parts = value.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return -1
  }
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

function isPrivateIpv4(hostname: string): boolean {
  const value = ipv4ToInt(hostname)
  if (value < 0) return false
  return PRIVATE_IPV4_RANGES.some(({ base, mask }) => {
    if (base < 0) return false
    const shift = 32 - mask
    return value >>> shift === base >>> shift
  })
}

/**
 * 是否是内网/本机目标。
 * 只做提示用途，P0 不阻止内网访问：用户可能确实要操作公司内网系统，
 * 安全边界是「确认条明确展示」，而不是静默拦截。
 */
export function isPrivateHostname(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!hostname) return false
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
  if (hostname === '::1' || hostname === '0:0:0:0:0:0:0:1') return true
  // IPv4-mapped IPv6：::ffff:127.0.0.1
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(hostname)
  if (mapped) return isPrivateIpv4(mapped[1]!)
  return isPrivateIpv4(hostname)
}

/** 端口不是标准的 80 / 443 时视为「非常规端口」，确认条需要高亮 */
export function isUnusualPort(url: URL): boolean {
  if (!url.port) return false
  return url.port !== '80' && url.port !== '443'
}

export interface TargetRisk {
  privateHost: boolean
  unusualPort: boolean
}

/** 汇总目标地址风险；确认条与日志都用这一份判断，避免两处口径不一致 */
export function describeTargetRisk(url: URL): TargetRisk {
  return {
    privateHost: isPrivateHostname(url.hostname),
    unusualPort: isUnusualPort(url),
  }
}
