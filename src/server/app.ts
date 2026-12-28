import {cultureRoutes} from './routes/culture.routes.js'
import Fastify, { type FastifyInstance, type FastifyReply, type HTTPMethods } from 'fastify'
import jwt from '@fastify/jwt'
import { loginLimit } from './services/login-limit.js'
import serve from '@fastify/static'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { Store } from './db/connection.js'
import { migrate } from './db/migrate.js'
import { auth } from './middlewares/auth.js'
import { authRoutes } from './routes/auth.routes.js'
import { adminRoutes } from './routes/admin.routes.js'
import { businessRoutes } from './routes/business.routes.js'
import { system, setting, check, fail, type Row, type Ctx } from './core.js'
import type { ClockProvider } from '../shared/types.js'
import { send, type Transport } from './services/wecom.service.js'
import { Scheduler } from './services/scheduler.service.js'
import { compensate } from './services/lock.service.js'
type RequestContext = Ctx & {
  user: Row
  claims: Row
  reply: FastifyReply
  headers: Row
  scheduler: Scheduler
}
export type Register = {
  app: FastifyInstance
  (method: HTTPMethods, path: string, fn: (c: RequestContext, b: Row, p: Row) => unknown): void
}
export async function createApp(
  options: {
    dir?: string
    clock?: ClockProvider
    live?: boolean
    transport?: Transport
    web?: string
  } = {},
) {
  const db = new Store(options.dir),
    clock = options.clock ?? Date,
    app = Fastify({ logger: false })
  migrate(db, clock.now())
  await app.register(jwt, { secret: setting(db, 'jwt_secret') })
  const limit = loginLimit(clock)
  const scheduler = new Scheduler(db, clock, options.transport ?? send, options.live ?? false)
  scheduler.start()
  app.addHook('onClose', async () => {
    scheduler.stop()
    while (scheduler.queue.busy) await new Promise((r) => setTimeout(r, 20))
    db.close()
  })
  app.setErrorHandler((e: any, req, reply) => {
    const status = e.business
      ? e.status
      : e.statusCode === 429
        ? 429
        : (e.statusCode >= 400 && e.statusCode < 500) || e.code?.startsWith('SQLITE_CONSTRAINT')
          ? 400
          : 500
    if (req.routeOptions.url === '/api/v1/auth/login' && [400, 401, 403].includes(status)) {
      const blocked = limit(req, reply, 'failure')
      if (blocked) return blocked
    }
    if (status === 500) console.error('请求失败', req.routeOptions.url, e.code ?? e.name)
    return reply.code(status).send(
      e.business
        ? { code: e.code, message: e.message, data: e.data }
        : {
            code: status === 429 ? 'RATE_LIMIT' : status === 400 ? 'INVALID_INPUT' : 'INTERNAL_ERROR',
            message:
              status === 429 ? '登录尝试过于频繁' : status === 400 ? '请求参数有误' : '服务暂时不可用',
          },
    )
  })
  const route: Register = Object.assign(
    (method: HTTPMethods, path: string, fn: Parameters<Register>[2]) => {
      const login = path === '/auth/login'
      app.route({
        method,
        url: '/api/v1' + path,

        handler: async (req, reply) => {
          if (login && limit(req, reply, 'check')) return reply
          const params = req.params as Row,
            b = (method === 'GET' ? req.query : (req.body ?? {})) as Row
          check(b && typeof b === 'object' && !Array.isArray(b))
          if (method !== 'GET' && b.termId === undefined && (req.query as Row).termId !== undefined)
            b.termId = (req.query as Row).termId
          const ctx: RequestContext = {
            db,
            now: clock.now(),
            actor: system,
            user: {},
            claims: {},
            scheduler,
            headers: req.headers,
            reply,
          }
          // A health probe must observe the backlog without processing it.
          const maintain =
            path !== '/admin/health' &&
            !path.startsWith('/auth/') &&
            !b.previewOnly &&
            !path.endsWith('/preview')
          // Commit overdue weeks independently. A rejected edit must not undo a seal.
          if (maintain) {
            auth(app, req, ctx, path)
            compensate({ ...ctx, actor: system })
          }
          const execute = () => {
            ctx.now = clock.now()
            if (b.previewOnly)
              check(
                (path === '/admin/terms' || path === '/admin/users/:id' || path.startsWith('/locks/')) &&
                  b.previewOnly === true,
              )
            if (!login) Object.assign(ctx, auth(app, req, ctx, path))
            // Recheck the boundary if the compensation itself crossed a deadline.
            if (
              maintain &&
              db.one(
                'select 1 from week_rules where sealed_at is null and week_lock_at<=?',
                new Date(ctx.now).toISOString(),
              )
            )
              compensate({ ...ctx, actor: system })
            return fn(ctx, b, params)
          }
          // Async backups run after the synchronous authorization transaction.
          const result = db.tx(() => ({ data: execute() }))
          if (login) limit(req, reply, 'success')
          const data = await result.data
          if (
            method !== 'GET' &&
            (path.startsWith('/admin/') || path.startsWith('/locks/')) &&
            !b.previewOnly &&
            !path.endsWith('/preview')
          ) {
            try {
              scheduler.reload()
            } catch {
              setTimeout(() => {
                try {
                  scheduler.reload()
                } catch {
                  console.error('调度恢复失败')
                }
              }, 1000).unref()
              fail('SCHEDULE_FAILED', 500)
            }
          }
          if (reply.sent || reply.hasHeader('content-disposition')) return data
          return { code: 0, message: 'ok', data: data ?? null }
        },
      })
    },
    { app },
  )
  authRoutes(route)
  cultureRoutes(route)
  businessRoutes(route)
  adminRoutes(route)
  app.get('/api/health', async (_, reply) => {
    try {
      if (db.one('select 1 from system_settings limit 1')) return { status: 'ok' }
    } catch {}
    return reply.code(503).send({ status: 'unavailable' })
  })
  const root = resolve(options.web ?? 'dist/web'),
    web = existsSync(resolve(root, 'index.html'))
  if (web) {
    app.addHook('onSend', async (req, reply, payload) => {
      const path = req.url.split('?')[0]
      if (!/^\/api(?:\/|$)/.test(path) && (reply.statusCode === 200 || reply.statusCode === 304)) {
        if (path.endsWith('.webmanifest')) reply.type('application/manifest+json; charset=utf-8')
        if (path.startsWith('/assets/'))
          reply.header('Cache-Control', 'public, max-age=31536000, immutable')
        else if (
          path === '/sw.js' ||
          path === '/manifest.webmanifest' ||
          path === '/index.html' ||
          path === '/' ||
          String(reply.getHeader('content-type')).startsWith('text/html')
        )
          reply.header('Cache-Control', 'no-cache')
      }
      return payload
    })
    await app.register(serve, { root, wildcard: false, cacheControl: false })
  }
  app.setNotFoundHandler((req, reply) => {
    if (!web || !['GET', 'HEAD'].includes(req.method) || /^\/api(?:[/?]|$)/.test(req.url))
      return reply.code(404).send({ code: 'NOT_FOUND', message: '接口不存在' })
    const path = req.url.split('?')[0]
    if (
      /^\/(assets|icons)(\/|$)/.test(path) ||
      /\.(?:m?js|css|png|svg|ico|map|webmanifest|webp|jpe?g|woff2?|wasm)$/i.test(path)
    )
      return reply.code(404).send({ code: 'NOT_FOUND', message: '静态资源不存在' })
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html')
  })
  await app.ready()
  return { app, db, scheduler }
}
