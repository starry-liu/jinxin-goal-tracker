import { changeMembers, assign, members } from '../services/members.service.js'
import { classId, defaultClass, writableClass } from '../core.js'
import { prompts } from '../services/culture.service.js'
import { health } from '../services/supervision.service.js'
import type { NotificationLogDTO, AuditLogDTO } from '../../shared/types.js'
import { auditDetail, notificationDetail } from '../services/logs.service.js'
import type { Register } from '../app.js'
import { hash, audit, str, check, id, flag, found, iso, setting, type Ctx, type Row } from '../core.js'
import { modules } from '../../shared/types.js'
import { password, publicUser } from './auth.routes.js'
import { moduleChange, moduleView, termList, saveTerm } from '../services/config.service.js'
import { syncParticipants } from '../services/participation.service.js'
import { unlock } from '../services/lock.service.js'
import { retry } from '../services/notification.service.js'
import { ledger } from '../services/ledger.service.js'
import { join } from 'node:path'
import { createReadStream } from 'node:fs'
import bcrypt from 'bcryptjs'
function manage(c: Ctx, b: Row, userId?: number) {
  const { db, now } = c
  const old = userId ? found(db.one('select * from users where id=?', userId)) : undefined
  const t = c.termId ?? defaultClass(db)
  const previous = old ? publicUser(c, old, t) : null
  const roles = ['isStudent', 'isCoach', 'directorModules'].some((k) => k in b)
  if (!old && roles) check(b.termId != null)

  const isCoach = flag(b.isCoach ?? previous?.isCoach ?? false)
  const removedRoles =
    isCoach && previous && !previous.isCoach
      ? [...(previous.isStudent ? ['STUDENT'] : []), ...previous.directorModules]
      : []
  const roleVersion = hash([t, userId, old?.sessionVersion, removedRoles, previous?.directorModules])
  const fields: Row = {
    isCoach,
    username: str(b.username ?? old?.username, 100),
    displayName: str(b.displayName ?? old?.displayName, 80),
    title: b.title ?? old?.title ?? '',
    avatarBg: b.avatarBg ?? old?.avatarBg ?? 'bg-indigo-600',
    mobile: b.mobile ?? old?.mobile ?? '',
    status: b.status ?? old?.status ?? 'ACTIVE',
    isAdmin: flag(b.isAdmin ?? old?.isAdmin ?? false),
    isStudent: flag(b.isStudent ?? (isCoach ? false : (previous?.isStudent ?? false))),
    updatedAt: now,
  }
  check(
    typeof fields.title === 'string' &&
      fields.title.length <= 100 &&
      /^bg-[a-z]+-\d{2,3}$/.test(fields.avatarBg) &&
      typeof fields.mobile === 'string' &&
      (!fields.mobile || /^1[3-9]\d{9}$/.test(fields.mobile)) &&
      ['ACTIVE', 'DISABLED'].includes(fields.status),
  )
  const dirs = b.directorModules ?? (isCoach ? [] : (previous?.directorModules ?? []))
  check(
    Array.isArray(dirs) && dirs.every((x) => modules.includes(x)) && new Set(dirs).size === dirs.length,
  )
  const dirChanged = [...dirs].sort().join() !== previous?.directorModules.join()
  if (userId === c.actor.id) check(fields.status === 'ACTIVE' && fields.isAdmin, 'FORBIDDEN', 403)
  check(!isCoach || (!fields.isStudent && !dirs.length))
  if (b.previewOnly) return { removedRoles, roleVersion }
  if (removedRoles.length)
    check(
      b.confirmRoleChange === true && b.roleVersion === roleVersion,
      'ROLE_CONFIRMATION_REQUIRED',
      409,
      { removedRoles, roleVersion },
    )
  const student = fields.isStudent
  delete fields.isStudent
  delete fields.isCoach
  if (old) {
    const revoke =
      (roles && (dirChanged || isCoach !== previous?.isCoach || student !== previous?.isStudent)) ||
      ['username', 'status', 'isAdmin'].some((k) => old[k] !== fields[k])
    // v4 CHECK disallows a global coach flag on an admin. Class roles remain untouched.
    if (fields.isAdmin && old.isCoach) fields.isCoach = false
    db.update(
      'users',
      {
        ...fields,
        disabledAt: fields.status === 'ACTIVE' ? null : (old.disabledAt ?? now),
        sessionVersion: old.sessionVersion + Number(revoke),
      },
      'id=?',
      userId,
    )
  } else
    userId = db.insert('users', {
      ...fields,
      isStudent: false,
      passwordHash: password(b.password ?? b.initialPassword),
      createdAt: now,
    })
  check(
    db.one("select 1 from users where is_admin=1 and status='ACTIVE' and must_change_password=0"),
    'FORBIDDEN',
    403,
  )
  const current = db.one('select id from terms where is_current=1')?.id
  let changes: Row[] = []
  if (roles) {
    check(t)
    changes = changeMembers(
      c,
      t,
      { userId, isStudent: student, isCoach, directorModules: dirs },
      false,
      true,
    ).changes
  }
  if (old && fields.status !== old.status && current) {
    if (fields.status === 'ACTIVE')
      db.run(
        "update term_members set sort_order=(select max(sort_order)+10 from term_members where term_id=?), revision=revision+1,updated_at=? where term_id=? and user_id=? and member_status='ACTIVE' and is_student=1",
        current,
        iso(now),
        current,
        userId,
      )
    changes.push(...syncParticipants(c, current, userId))
  }
  const user = publicUser(c, found(db.one('select * from users where id=?', userId)), t)
  audit(c, 'USER_SAVE', 'user', userId!, {
    before: previous,
    after: user,
    previousStatus: old?.status,
    status: fields.status,
  })
  return { ...user, status: fields.status, changes }
}
export function adminRoutes(r: Register) {
  const a = '/admin',
    m = a + '/modules/:moduleCode'
  r('GET', a + '/health', health)
  r('GET', a + '/users', (c, b) => {
    const term = c.termId ? { id: c.termId } : null
    return c.db
      .all('select * from users order by sort_order,id')
      .filter(
        (u) =>
          (!b.status || u.status === b.status) &&
          (!b.keyword || [u.displayName, u.title, u.username].some((s) => s.includes(b.keyword))),
      )
      .map((u) => {
        const week =
          term && publicUser(c, u).isStudent && u.status === 'ACTIVE'
            ? ledger(c, term.id, b.moduleCode || 'career', u.id, false).weeks.find((x) => x.isCurrent)
            : null
        return {
          ...publicUser(c, u),
          mobile: u.mobile,
          status: u.status,
          trafficLight: week?.trafficLight,
          canUnlock: week?.permissions.canUnlock,
        }
      })
  })
  r('POST', a + '/users', (c, b) => manage(c, b))
  r('PATCH', a + '/users/:id', (c, b, p) => manage(c, b, id(p.id)))
  for (const endpoint of ['/admin/users/:id/reset-password', '/admin/accounts/:id/reset-password'])
    r('POST', endpoint, (c, b, p) => {
      const u = id(p.id)
      check(u !== c.actor.id, 'FORBIDDEN', 403)
      check(
        c.db.run(
          'update users set password_hash=?,must_change_password=1,session_version=session_version+1,setup_expires_at=null,is_setup_pending=0,updated_at=? where id=?',
          password(b.newPassword ?? b.password),
          iso(c.now),
          u,
        ).changes,
        'NOT_FOUND',
        404,
      )
      audit(c, 'RESET_PASSWORD', 'user', u)
      return { id: u }
    })
  const root = '/admin/terms/:termId',
    team = root + '/members',
    cm = root + '/modules/:moduleCode'
  r('GET', '/admin/accounts', (c) => {
    const relations = c.db.all(
      `select m.*,t.name,(select json_group_array(module_code) from term_module_directors d where d.term_id=m.term_id and d.user_id=m.user_id) dirs from term_members m join terms t on t.id=m.term_id order by t.start_date desc`,
    )
    const byUser = new Map<number, Row[]>()
    for (const { dirs, ...x } of relations) {
      if (!byUser.has(x.userId)) byUser.set(x.userId, [])
      byUser.get(x.userId)!.push({ ...x, directorModules: JSON.parse(dirs) })
    }
    return c.db
      .all(
        'select id,username,display_name,title,avatar_bg,mobile,status,is_admin,must_change_password from users order by id',
      )
      .map((x) => ({ ...x, memberships: byUser.get(x.id) ?? [] }))
  })
  function account(c: Ctx, b: Row, u?: number) {
    check(!['isCoach', 'isStudent', 'directorModules', 'termId'].some((k) => k in b))
    return manage(c, b, u)
  }
  r('POST', '/admin/accounts', (c, b) => account(c, b))
  r('PATCH', '/admin/accounts/:id', (c, b, p) => account(c, b, id(p.id)))
  r('GET', '/admin/migration-issues', (c) => c.db.all('select * from migration_issues order by id'))
  r('GET', team, (c) => members(c, classId(c)))
  r('GET', team + '/:userId/events', (c, b, p) =>
    c.db.all(
      'select * from term_member_events where term_id=? and user_id=? order by id desc',
      classId(c),
      id(p.userId),
    ),
  )
  r('POST', team + '/preview', (c, b) => changeMembers(c, classId(c), b, true))
  for (const method of ['POST', 'PUT'] as const)
    r(method, team, (c, b) => changeMembers(c, classId(c), b))
  r('PATCH', team + '/:userId', (c, b, p) => {
    check(!b.members && !b.userIds)
    return changeMembers(c, classId(c), { ...b, userId: id(p.userId) })
  })
  for (const path of [m, cm])
    r('PUT', path + '/directors', (c, b, p) => assign(c, classId(c), p.moduleCode, b.userIds))
  r('GET', cm, (c, b, p) => moduleView(c, p.moduleCode))
  r('POST', cm + '/preview', (c, b, p) => moduleChange(c, p.moduleCode, b, false))
  r('PUT', cm, (c, b, p) => moduleChange(c, p.moduleCode, b, true))
  r('GET', cm + '/prompts', (c, b, p) => prompts(c, p.moduleCode))
  r('PUT', cm + '/prompts', (c, b, p) => prompts(c, p.moduleCode, b))
  r('GET', root + '/features', (c) =>
    c.db.one('select * from term_features where term_id=?', classId(c)),
  )
  r('PUT', root + '/features', (c, b) => {
    writableClass(c)
    const t = classId(c),
      row = found(c.db.one('select * from term_features where term_id=?', t))
    check(b.revision === row.revision, 'VERSION_CONFLICT', 409, row)
    for (const k of [
      'partnersEnabled',
      'supportEnabled',
      'momentsEnabled',
      'reflectionsEnabled',
      'journeyEnabled',
    ])
      if (k in b) row[k] = flag(b[k])
    if ('themeKey' in b) {
      check(['INDIGO', 'AMBER', 'TEAL'].includes(b.themeKey))
      row.themeKey = b.themeKey
    }
    row.updatedAt = c.now
    row.revision++
    c.db.update('term_features', row, 'term_id=?', t)
    audit(c, 'TERM_FEATURES', 'term', t, row)
    return row
  })
  r('POST', a + '/submissions/unlock', unlock)
  r('GET', a + '/terms', (c) => termList(c, true))
  r('POST', a + '/terms', (c, b) => saveTerm(c, b, false))
  r('PUT', a + '/terms', (c, b) => saveTerm(c, b, true))
  r('GET', m, (c, _b, p) => moduleView(c, p.moduleCode))
  r('POST', m + '/preview', (c, b, p) => moduleChange(c, p.moduleCode, b, false))
  r('PUT', m, (c, b, p) => moduleChange(c, p.moduleCode, b, true))
  for (const route of [m, cm])
    r('POST', route + '/test-webhook', (c, b, p) => {
      const id = c.scheduler.queue.test(classId(c), p.moduleCode, b)
      return c.db.one(
        "select id,term_id,status,json_extract(payload_json,'$.batch') batch from notification_logs where id=?",
        id,
      )
    })
  r('GET', a + '/notifications', (c, b) =>
    c.db
      .all<
        Omit<NotificationLogDTO, 'attempts' | 'detail'> & { times: string; eventDetail: string | null }
      >(
        `
    select id,term_id,(select name from terms where id=n.term_id) term_name,
    case when invalidated_at is not null then coalesce(json_extract(payload_json,'$.invalidationReason'),error_msg,'业务事件已失效') end invalidation_reason,module_code,invalidated_at,review_conclusion,event_detail,channel,message_kind,part_no,status,notify_type,created_at,updated_at,next_try_at,expires_at,retry_count,error_msg,
    json_extract(payload_json,'$.batch') batch,json_extract(payload_json,'$.total') part_total,
    (select json_group_array(started_at) from notification_attempts where notification_id=n.id) times
    from notification_logs n where (? is null or term_id=?) and (? is null or channel=?)
    and (? is null or module_code=?) and (? is null or status=?) order by id desc`,
        b.termId ?? null,
        b.termId ?? null,
        b.channel || null,
        b.channel || null,
        b.moduleCode || null,
        b.moduleCode || null,
        b.status || null,
        b.status || null,
      )
      .map(({ times, eventDetail, ...x }): NotificationLogDTO => ({
        ...x,
        detail: notificationDetail({ ...x, eventDetail }),
        attempts: JSON.parse(times).map(Date.parse),
      })),
  )
  r('POST', a + '/notifications/:id/retry', (c, b, p) => retry(c, id(p.id), b))
  r('GET', a + '/backups', (c) => c.db.list())
  r('POST', a + '/backups', async (c) => {
    const info = await c.db.backup(c.now)
    audit(c, 'BACKUP', 'backup', info.filename)
    return info
  })
  r('GET', a + '/backups/:filename/download', (c, _b, p) => {
    const pass = c.headers['x-admin-password']
    check(typeof pass === 'string' && bcrypt.compareSync(pass, c.user.passwordHash), 'UNAUTHORIZED', 401)
    const f = found(c.db.list().find((x) => x.filename === p.filename))
    const path = join(c.db.backups, f.filename)
    c.db.verify(path)
    audit(c, 'DOWNLOAD', 'backup', f.filename)
    c.reply
      .header('content-disposition', 'attachment; filename="' + f.filename + '"')
      .header('cache-control', 'no-store')
      .type('application/octet-stream')
    return createReadStream(path)
  })
  r('GET', a + '/audit-logs', (c) =>
    c.db
      .all<Omit<AuditLogDTO, 'detail'> & { detailJson: string }>(
        "select a.detail_json,a.id,a.operator_id,a.action,a.target_type,a.target_id,a.created_at,case when u.status='ACTIVE' then u.display_name end actor from audit_logs a left join users u on u.id=a.operator_id order by a.id desc",
      )
      .map(({ detailJson, ...x }): AuditLogDTO => ({
        ...x,
        detail: auditDetail(x.action, JSON.parse(detailJson)),
      })),
  )
  const settings = (c: Ctx) => ({
    systemTitle: setting(c.db, 'system_title'),
    appBaseUrl: setting(c.db, 'app_base_url'),
  })
  r('GET', a + '/settings', settings)
  r('PUT', a + '/settings', (c, b) => {
    const before = settings(c),
      url = b.appBaseUrl ?? before.appBaseUrl
    check(
      typeof url === 'string' &&
        url.length <= 150 &&
        (!url || (/^https?:\/\/[\w.-]+(:\d+)?(\/[\w.\/-]*)?$/.test(url) && URL.canParse(url))),
    )
    const after = {
      systemTitle: str(b.systemTitle ?? before.systemTitle, 100),
      appBaseUrl: url.replace(/\/$/, ''),
    }
    for (const [k, v] of [
      ['system_title', after.systemTitle],
      ['app_base_url', after.appBaseUrl],
    ])
      c.db.run('insert or replace into system_settings values(?,?,?)', k, v, iso(c.now))
    audit(c, 'SETTINGS', 'system', 1, { before, after })
    return after
  })
}
