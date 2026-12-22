const CACHE_NAME = 'jinxin-shell-__VERSION__'
const shell = __SHELL__

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      await Promise.all(
        shell.map(async (path) => {
          const response = await fetch(path, { cache: 'reload', redirect: 'error' })
          const html = /text\/html/i.test(response.headers.get('content-type') || '')
          if (response.status !== 200 || html !== (path === '/index.html'))
            throw new Error('Invalid shell resource: ' + path)
          await cache.put(path, response)
        }),
      )
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((name) => name.startsWith('jinxin-shell-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

async function navigation(req) {
  try {
    return await fetch(req)
  } catch {
    // Never cache the requested URL or a per-user navigation response.
    const cache = await caches.open(CACHE_NAME)
    return (await cache.match('/index.html')) || Response.error()
  }
}

async function update(cache, req) {
  const response = await fetch(req)
  if (
    response.status === 200 &&
    !response.redirected &&
    !/text\/html/i.test(response.headers.get('content-type') || '')
  ) {
    await cache.put(req, response.clone()).catch(() => {})
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/'))
    return
  if (req.mode === 'navigate') {
    event.respondWith(navigation(req))
    return
  }
  const asset = url.pathname.startsWith('/assets/')
  if (
    !asset &&
    !url.pathname.startsWith('/icons/') &&
    !['/apple-touch-icon.png', '/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)
  )
    return

  const cache = caches.open(CACHE_NAME)
  const hit = cache.then((c) => c.match(req))
  if (asset) {
    event.respondWith(hit.then((result) => result || cache.then((c) => update(c, req))))
  } else {
    const refresh = cache.then((c) => update(c, req))
    event.waitUntil(refresh.catch(() => {}))
    event.respondWith(hit.then((result) => result || refresh))
  }
})
