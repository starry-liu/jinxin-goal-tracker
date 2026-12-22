import { check, fail, member, type Row, type Ctx } from '../core.js'
import type { Store } from '../db/connection.js'
import type { Actor } from '../../shared/types.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
export function identity(db: Store, u: Row): Actor {
  return {
    ...member(u),
    isAdmin: u.isAdmin,
    isStudent: u.isStudent,
    directorModules: db
      .all('select module_code from module_directors where user_id=? order by module_code', u.id)
      .map((r) => r.moduleCode),
  }
}
export function auth(app: FastifyInstance, req: FastifyRequest, c: Ctx, path: string) {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  check(token, 'UNAUTHORIZED', 401)
  let claims: Row
  try {
    claims = app.jwt.verify<Row>(token)
  } catch {
    fail('UNAUTHORIZED', 401)
  }
  const user = c.db.one('select * from users where id=?', claims.uid)
  check(user, 'UNAUTHORIZED', 401)
  check(user.status === 'ACTIVE', 'ACCOUNT_DISABLED', 403)
  check(user.sessionVersion === claims.version && claims.until > c.now, 'UNAUTHORIZED', 401)
  check(
    !user.mustChangePassword ||
      ['/auth/change-password', '/auth/bootstrap', '/auth/logout'].includes(path),
    'MUST_CHANGE_PASSWORD',
    403,
  )
  c.actor = identity(c.db, user)
  if (path.startsWith('/admin/')) check(c.actor.isAdmin, 'FORBIDDEN', 403)
  return { user, claims }
}
