import { health } from '../services/supervision.service.js'
import type { NotificationLogDTO, AuditLogDTO } from '../../shared/types.js'
import { auditDetail, notificationDetail } from '../services/logs.service.js'
import type { Register } from '../app.js'
import { hash, audit, str, check, id, flag, found, iso, setting, type Ctx, type Row } from '../core.js'
import { modules } from '../../shared/types.js'
import { password, publicUser } from './auth.routes.js'
import { moduleChange, moduleView, termInfo, saveTerm } from '../services/config.service.js'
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
  const previous = old ? publicUser(c, old) : null
  const isCoach = flag(b.isCoach ?? old?.isCoach ?? false)
  const removedRoles =
    isCoach && previous && !previous.isCoach
      ? [
          ...(previous.isStudent ? ['STUDENT'] : []),
          ...(previous.isAdmin ? ['ADMIN'] : []),
          ...previous.directorModules,
        ]
      : []
  const roleVersion = hash([userId, old?.sessionVersion, removedRoles])
  const fields: Row = {
    isCoach,
    username: str(b.username ?? old?.username, 100),
    displayName: str(b.displayName ?? old?.displayName, 80),
    title: b.title ?? old?.title ?? '',
    avatarBg: b.avatarBg ?? old?.avatarBg ?? 'bg-indigo-600',
    mobile: b.mobile ?? old?.mobile ?? '',
    status: b.status ?? old?.status ?? 'ACTIVE',
    isAdmin: flag(b.isAdmin ?? (!isCoach && old?.isAdmin) ?? false),
    isStudent: flag(b.isStudent ?? (isCoach ? false : (old?.isStudent ?? true))),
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
  check(!isCoach || (!fields.isAdmin && !fields.isStudent && !dirs.length))
  if (b.previewOnly) return { removedRoles, roleVersion }
  if (removedRoles.length)
    check(
      b.confirmRoleChange === true && b.roleVersion === roleVersion,
      'ROLE_CONFIRMATION_REQUIRED',
      409,
      { removedRoles, roleVersion },
    )
  if (fields.isStudent && fields.status === 'ACTIVE' && (!old?.isStudent || old.status !== 'ACTIVE'))
    fields.sortOrder = db.one('select coalesce(max(sort_order),0)+10 n from users')!.n
  if (old) {
    if (dirChanged) db.run('delete from module_directors where user_id=?', userId)
    const revoke =
      dirChanged ||
      ['username', 'status', 'isAdmin', 'isStudent', 'isCoach'].some((k) => old[k] !== fields[k])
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
      passwordHash: password(b.password ?? b.initialPassword),
      createdAt: now,
    })
  if (dirChanged) {
    for (const moduleCode of dirs) db.insert('module_directors', { userId, moduleCode, createdAt: now })
  }
  check(
    db.one("select 1 from users where is_admin=1 and status='ACTIVE' and must_change_password=0"),
    'FORBIDDEN',
    403,
  )
  const changes = syncParticipants(c, userId)
  const user = publicUser(c, found(db.one('select * from users where id=?', userId)))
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
    const term = c.db.one('select id from terms where is_current=1')
    return c.db
      .all('select * from users order by sort_order,id')
      .filter(
        (u) =>
          (!b.status || u.status === b.status) &&
          (!b.keyword || [u.displayName, u.title, u.username].some((s) => s.includes(b.keyword))),
      )
      .map((u) => {
        const week =
          term && u.isStudent && u.status === 'ACTIVE'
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
  r('POST', a + '/users/:id/reset-password', (c, b, p) => {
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
  r('PUT', m + '/directors', (c, b, p) => {
    const moduleCode = p.moduleCode,
      db = c.db
    check(modules.includes(moduleCode) && Array.isArray(b.userIds))
    const next: number[] = [...new Set<number>(b.userIds.map(id))]
    const old = db
      .all('select user_id from module_directors where module_code=?', moduleCode)
      .map((x) => x.userId)
    for (const userId of new Set([...next, ...old])) {
      if (next.includes(userId))
        check(
          !found(db.one("select id,is_coach from users where id=? and status='ACTIVE'", userId))
            .isCoach,
        )
      if (next.includes(userId) === old.includes(userId)) continue
      if (next.includes(userId)) db.insert('module_directors', { userId, moduleCode, createdAt: c.now })
      else db.run('delete from module_directors where module_code=? and user_id=?', moduleCode, userId)
      db.run('update users set session_version=session_version+1 where id=?', userId)
    }
    audit(c, 'DIRECTORS', 'module', moduleCode, { old, next })
    return { userIds: next }
  })
  r('POST', a + '/submissions/unlock', unlock)
  r('GET', a + '/terms', (c) =>
    c.db.all('select * from terms order by start_date desc').map((t) => termInfo(c, t)),
  )
  r('POST', a + '/terms', (c, b) => saveTerm(c, b, false))
  r('PUT', a + '/terms', (c, b) => saveTerm(c, b, true))
  r('GET', m, (c, _b, p) => moduleView(c, p.moduleCode))
  r('POST', m + '/preview', (c, b, p) => moduleChange(c, p.moduleCode, b, false))
  r('PUT', m, (c, b, p) => moduleChange(c, p.moduleCode, b, true))
  r('POST', m + '/test-webhook', (c, b, p) => {
    const id = c.scheduler.queue.test(p.moduleCode, b)
    return c.db.one(
      "select id,status,json_extract(payload_json,'$.batch') batch from notification_logs where id=?",
      id,
    )
  })
  r('GET', a + '/notifications', (c, b) =>
    c.db
      .all<
        Omit<NotificationLogDTO, 'attempts' | 'detail'> & { times: string; eventDetail: string | null }
      >(
        `
    select id,term_id,module_code,invalidated_at,review_conclusion,event_detail,channel,message_kind,part_no,status,notify_type,created_at,updated_at,next_try_at,expires_at,retry_count,error_msg,
    json_extract(payload_json,'$.batch') batch,json_extract(payload_json,'$.total') part_total,
    (select json_group_array(started_at) from notification_attempts where notification_id=n.id) times
    from notification_logs n order by id desc`,
      )
      .filter(
        (x) => (!b.moduleCode || x.moduleCode === b.moduleCode) && (!b.status || b.status === x.status),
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
    check(
      typeof pass === 'string' && bcrypt.compareSync(pass, c.user.passwordHash),
      'UNAUTHORIZED',
      401,
    )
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
