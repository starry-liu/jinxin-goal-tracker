import { check, fail, found, id, member, type Row, type Ctx } from '../core.js'
import type { Store } from '../db/connection.js'
import type { Actor, TermAccess } from '../../shared/types.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
export function access(db: Store, u: Row, t?: number): TermAccess {
  const row = t
    ? found(
        db.one(
          `select t.is_current,t.is_archived,m.* from terms t left join term_members m on t.id=m.term_id and m.user_id=? where t.id=?`,
          u.id,
          t,
        ),
      )
    : undefined
  const active = row?.memberStatus === 'ACTIVE' && u.status === 'ACTIVE'
  const history = row?.memberStatus === 'GRADUATED' || !!row?.allowExitedHistory
  const roles = active
    ? db.all(
        'select module_code,is_enabled from term_module_directors join term_module_configs using(term_id,module_code) where user_id=? and term_id=? order by module_code',
        u.id,
        t,
      )
    : []
  return {
    termId: t ?? null,
    memberStatus: row?.memberStatus ?? null,
    allowExitedHistory: !!row?.allowExitedHistory,
    canAccess: u.status === 'ACTIVE' && !!row && (u.isAdmin || active || history),
    isStudent: !!(row?.isStudent && (active || history)),
    isCoach: !!(active && row?.isCoach),
    enabledDirectorModules: roles.filter((r) => r.isEnabled).map((r) => r.moduleCode),
    directorModules: roles.map((r) => r.moduleCode),
    isReadOnly: !active || !row?.isCurrent || !!row.isArchived,
  }
}
export function identity(
  db: Store,
  u: Row,
  t = db.one('select id from terms where is_current=1')?.id,
): Actor {
  const a = access(db, u, t)
  return {
    ...member(u),
    isAdmin: u.isAdmin,
    isStudent: a.isStudent,
    isCoach: a.isCoach,
    enabledDirectorModules: a.enabledDirectorModules,
    directorModules: a.directorModules,
  }
}
function requested(db: Store, req: FastifyRequest, path: string) {
  const p = req.params as Row,
    b = (req.method === 'GET' ? req.query : (req.body ?? {})) as Row
  let t = p.termId ?? b.termId
  if (p.termId != null && b.termId != null) check(id(p.termId) === id(b.termId))
  const record = p.snapshotId
    ? db.one('select term_id from weekly_snapshots where id=?', id(p.snapshotId))
    : path.endsWith('/followups/:id')
      ? db.one('select term_id from weekly_followups where id=?', id(p.id))
      : path.endsWith('/toggle')
        ? db.one(
            'select term_id from daily_tasks d join week_submissions s on d.submission_id=s.id where d.id=?',
            id(p.taskId ?? p.id),
          )
        : undefined
  if (record) {
    check(t == null || id(t) === record.termId, 'NOT_FOUND', 404)
    t = record.termId
  }
  if (path === '/today') t = undefined
  return t == null ? db.one('select id from terms where is_current=1')?.id : id(t)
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
  if (path.startsWith('/admin/')) check(user.isAdmin, 'FORBIDDEN', 403)
  const t = requested(c.db, req, path)
  c.termId = t
  const a = access(c.db, user, t)
  c.actor = {
    ...member(user),
    isReadOnly: a.isReadOnly,
    isAdmin: user.isAdmin,
    isStudent: a.isStudent,
    isCoach: a.isCoach,
    directorModules: a.directorModules,
    enabledDirectorModules: a.enabledDirectorModules,
  }
  if (!path.startsWith('/auth/') && !path.startsWith('/admin/')) {
    if (t && !user.isAdmin) check(a.canAccess, 'FORBIDDEN', 403)
    if (a.memberStatus === 'EXITED' || a.memberStatus === 'GRADUATED') {
      const archiveRead =
        req.method === 'GET' &&
        (path.startsWith('/workbench/') ||
          path === '/growth-vision' ||
          path.endsWith('/culture') ||
          path.endsWith('/prompts'))
      if (
        !archiveRead &&
        !user.isAdmin &&
        c.db.one('select is_archived from terms where id=?', t)?.isArchived
      )
        fail('TERM_READ_ONLY', 409)
      check(
        user.isAdmin ? req.method === 'GET' || path === '/roster/order' : archiveRead,
        'FORBIDDEN',
        403,
      )
    }
    if (!t && !user.isAdmin && path !== '/today') check(false, 'FORBIDDEN', 403)
  }
  // Only the requested class's coaching role applies here. Admin routes authorize separately.
  const coaching =
    (req.method === 'PATCH' && path === '/support-requests/:id') ||
    (req.method === 'POST' && path === '/workbench/:moduleCode/week/:weekStart/followups') ||
    (req.method === 'PATCH' && path === '/workbench/:moduleCode/followups/:id')
  if (
    c.actor.isCoach &&
    !path.startsWith('/admin/') &&
    req.method !== 'GET' &&
    !path.startsWith('/auth/') &&
    path !== '/roster/order' &&
    !coaching
  )
    fail('FORBIDDEN', 403)
  return { user, claims }
}
