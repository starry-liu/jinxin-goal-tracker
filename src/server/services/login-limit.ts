import { isIP } from 'node:net'
import type { FastifyRequest, FastifyReply } from 'fastify'
import type { ClockProvider } from '../../shared/types.js'

function address(input: string) {
  const ip = input.trim()
  if (isIP(ip) === 4) return ip
  if (isIP(ip) !== 6 || ip.includes('%')) return ''
  const v6 = new URL('http://[' + ip + ']/').hostname.slice(1, -1)
  if (!v6.startsWith('::ffff:')) return v6
  return v6
    .slice(7)
    .split(':')
    .flatMap((v) => {
      const n = parseInt(v, 16)
      return [n >> 8, n & 255]
    })
    .join('.')
}
function client(req: FastifyRequest) {
  const ip = address(req.ip) || req.ip
  if (ip !== '::1' && !/^(?:127|10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./.test(ip)) return ip
  for (const h of ['x-forwarded-for', 'x-real-ip']) {
    const first = String(req.headers[h] ?? '')
      .split(',')
      .find((x) => x.trim())
    const parsed = first && address(first)
    if (parsed) return parsed
  }
  return ip
}
type Bucket = { until: number; count: number }
export function loginLimit(clock: ClockProvider) {
  const accounts = new Map<string, Bucket>(),
    ips = new Map<string, Bucket>()
  function bucket(map: Map<string, Bucket>, key: string, now: number) {
    const old = map.get(key)
    if (old && old.until > now) return old
    map.delete(key)
    return { until: now + 300000, count: 0 }
  }
  function fail(map: Map<string, Bucket>, key: string, b: Bucket) {
    if (!map.has(key) && map.size >= 5000) map.delete(map.keys().next().value!)
    b.count++
    map.set(key, b)
  }
  return (req: FastifyRequest, reply: FastifyReply, outcome: 'check' | 'failure' | 'success') => {
    const now = clock.now(),
      ip = client(req),
      user = (req.body as { username?: unknown } | null)?.username
    const key = ip + '|' + (typeof user === 'string' ? user.trim().toLowerCase().slice(0, 100) : '')
    if (outcome === 'success') {
      accounts.delete(key)
      return
    }
    const a = bucket(accounts, key, now),
      p = bucket(ips, ip, now)
    const until = Math.max(a.count >= 15 ? a.until : 0, p.count >= 120 ? p.until : 0)
    if (until > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((until - now) / 1000))
      const minutes = Math.floor(retryAfterSeconds / 60)
      const wait = (minutes ? minutes + ' 分 ' : '') + (retryAfterSeconds % 60) + ' 秒'
      return reply
        .code(429)
        .header('Retry-After', retryAfterSeconds)
        .send({
          code: 'RATE_LIMIT',
          message: '登录尝试过于频繁，请在 ' + wait + '后重试',
          data: { retryAfterSeconds },
        })
    }
    if (outcome === 'failure') {
      fail(accounts, key, a)
      fail(ips, ip, p)
    }
  }
}
