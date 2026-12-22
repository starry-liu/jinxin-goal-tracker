import { afterAll, beforeAll, expect, test } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../src/server/app'

const dir = mkdtempSync(join(tmpdir(), 'jx-pwa-'))
const web = join(dir, 'web')
let app: Awaited<ReturnType<typeof createApp>>['app']

function build(out: string) {
  execFileSync(
    process.execPath,
    [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir'],
    {
      env: { ...process.env, NODE_ENV: 'production' },
    },
  )
  return readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(out, join(f.parentPath, f.name)))
    .sort()
}
let files: string[]
beforeAll(async () => {
  files = build(web)
  app = (await createApp({ dir: join(dir, 'db'), web })).app
}, 60000)
afterAll(async () => {
  await app?.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
})

test('PWA 两次独立构建的文件集合和每个字节一致', () => {
  const other = join(dir, 'repeat')
  expect(build(other)).toEqual(files)
  for (const file of files)
    expect(readFileSync(join(web, file)).equals(readFileSync(join(other, file))), file).toBe(true)
})
test('清单独立图标用途、PNG 文件头和像素尺寸', async () => {
  const manifest = await app.inject('/manifest.webmanifest')
  expect(manifest.headers['content-type']).toBe('application/manifest+json; charset=utf-8')
  const icons = [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ]
  expect(manifest.json()).toMatchObject({
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    icons,
  })
  for (const { src, sizes } of [...icons, { src: '/apple-touch-icon.png', sizes: '180x180' }]) {
    const response = await app.inject(src)
    expect(response.headers['content-type']).toBe('image/png')
    const bytes = response.rawPayload
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20)).toBe(sizes)
  }
})
test('清单、SW 与路由壳层不使用强缓存，哈希资源长期缓存', async () => {
  for (const path of [
    '/sw.js',
    '/manifest.webmanifest',
    '/index.html',
    '/',
    '/login',
    '/reports?termId=1',
    '/workbench',
    '/admin',
  ]) {
    const r = await app.inject(path)
    expect(r.statusCode, path).toBe(200)
    expect(r.headers['cache-control'], path).toBe('no-cache')
    if (path === '/sw.js') expect(r.body).toMatch(/jinxin-shell-[a-f0-9]{12}/)
    else if (path !== '/manifest.webmanifest')
      expect(r.body).toBe(readFileSync(join(web, 'index.html'), 'utf8'))
  }
  const script = files.find((f) => f.startsWith('assets') && f.endsWith('.js'))!
  const r = await app.inject('/' + script.replaceAll('\\', '/'))
  expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable')
})
test('缺失静态资源与未知 API 均不返回 SPA', async () => {
  for (const path of [
    '/assets/missing.js',
    '/assets/no-extension',
    '/icons/missing',
    '/absent.png?x=1',
    '/missing.css',
    '/a.svg',
    '/a.ico',
    '/bad.map',
    '/gone.webmanifest',
    '/api',
    '/api/not-found',
  ]) {
    const r = await app.inject(path)
    expect(r.statusCode, path).toBe(404)
    expect(r.headers['content-type']).not.toContain('text/html')
  }
})
