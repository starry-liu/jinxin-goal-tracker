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
  if (path === '/admin/audit-logs') return undefined
  const p = req.params as Row
  const ids = [p.termId, (req.query as Row).termId, (req.body as Row | undefined)?.termId]
    .filter((x) => x !== undefined)
    .map(id)
  check(ids.every((x) => x === ids[0]))
  const tables: Record<string, string> = {
    '/partner-pairs/:id': 'partner_pairs',
    '/partner-pairs/:id/shared': 'partner_pairs',
    '/admin/partner-pairs/:id': 'partner_pairs',
    '/support-requests/:id': 'support_requests',
    '/terms/:termId/moments/:id': 'team_moments',
    '/admin/notifications/:id/retry': 'notification_logs',
    '/workbench/:moduleCode/followups/:id': 'weekly_followups',
  }
  const table = p.snapshotId ? 'weekly_snapshots' : tables[path]
  const record = table
    ? db.one('select term_id from ' + table + ' where id=?', id(p.snapshotId ?? p.id))
    : path.endsWith('/toggle')
      ? db.one(
          'select term_id from daily_tasks d join week_submissions s on d.submission_id=s.id where d.id=?',
          id(p.taskId),
        )
      : undefined
  if (record) check(!ids.length || ids[0] === record.termId, 'NOT_FOUND', 404)
  if (path !== '/today' && (record || ids.length)) return record ? record.termId : ids[0]
  return db.one('select id from terms where is_current=1 and is_archived=0')?.id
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
    if (
      path === '/today' &&
      (!a.canAccess || a.memberStatus === 'GRADUATED' || a.memberStatus === 'EXITED')
    ) {
      c.termId = undefined
      return { user, claims }
    }
    if (t && !user.isAdmin) check(a.canAccess, 'FORBIDDEN', 403)
    if (a.memberStatus === 'EXITED' || a.memberStatus === 'GRADUATED') {
      const query = req.query as Row
      if (!user.isAdmin)
        check(
          [query.userId, query.targetUserId].every((v) => v == null || id(v) === user.id),
          'FORBIDDEN',
          403,
        )
      const archiveRead =
        req.method === 'GET' &&
        ((path.startsWith('/workbench/') && !path.endsWith('/copy-preview')) ||
          path.endsWith('/growth-timeline') ||
          path.endsWith('/growth-summary') ||
          path === '/growth-vision' ||
          path.endsWith('/culture') ||
          path.endsWith('/prompts'))
      // Keep the published TERM_READ_ONLY contract for legacy archived operations.
      if (
        !archiveRead &&
        a.memberStatus === 'GRADUATED' &&
        (path.endsWith('/toggle') ||
          path.endsWith('/reflection') ||
          path.endsWith('/moments') ||
          (req.method === 'PUT' && path.endsWith('/outcomes')) ||
          path === '/partner-pairs/shared' ||
          path === '/support-requests/:id') &&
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
    if (path.startsWith('/reports/') && !a.isStudent && !user.isAdmin)
      check(
        a.isCoach || a.enabledDirectorModules.includes((req.params as Row).moduleCode),
        'FORBIDDEN',
        403,
      )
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
  const business =
    !path.startsWith('/admin/') ||
    ['/admin/submissions/unlock', '/admin/partner-pairs'].includes(path)
  if (
    business &&
    !path.startsWith('/auth/') &&
    path !== '/roster/order' &&
    req.method !== 'GET' &&
    t
  )
    check(
      c.db.one('select 1 from terms where id=? and is_current=1 and is_archived=0', t),
      'TERM_READ_ONLY',
      409,
    )
  return { user, claims }
}
