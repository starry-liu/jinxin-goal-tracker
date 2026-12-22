import { check } from '../core.js'
export function webhook(url: string) {
  check(
    typeof url === 'string' &&
      /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-zA-Z0-9_-]+$/.test(url),
  )
  const parsed = new URL(url)
  check(parsed.href === url && parsed.searchParams.size === 1 && parsed.searchParams.has('key'))
  return url
}
export type Line = { userId?: number; text: string; mention?: boolean }
export function splitLines(lines: Line[], budget = 3800) {
  const parts: Line[][] = []
  let used = 0,
    part: Line[] = []
  for (const line of lines) {
    if (used && used + 1 + Buffer.byteLength(line.text) > budget) {
      parts.push(part)
      part = []
      used = 0
    }
    let text = ''
    if (used) used++
    for (const ch of line.text) {
      const n = Buffer.byteLength(ch)
      if (used + n > budget) {
        part.push({ ...line, text })
        parts.push(part)
        part = []
        used = 0
        text = ''
      }
      used += n
      text += ch
    }
    if (text) part.push({ ...line, text })
  }
  if (part.length) parts.push(part)
  return parts
}
export type Delivery = 'SUCCESS' | 'TEMP' | 'FAILED' | 'UNKNOWN'
export type Transport = (url: string, payload: unknown) => Promise<Delivery>
export const send: Transport = async (url, payload) => {
  try {
    const response = await fetch(webhook(url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    })
    const result = (await response.json()) as { errcode?: number }
    if (typeof result.errcode !== 'number') return 'UNKNOWN'
    if (result.errcode === 0) return response.ok ? 'SUCCESS' : 'UNKNOWN'
    return [-1, 45009].includes(result.errcode) ? 'TEMP' : 'FAILED'
  } catch {
    return 'UNKNOWN'
  }
}
