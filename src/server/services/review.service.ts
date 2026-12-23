import {
  audit,
  canInspectModule,
  check,
  found,
  id,
  isModuleDirector,
  visible,
  type Ctx,
  type Row,
} from '../core.js'
import type { FollowupDTO, ReflectionDTO, ReviewDTO, TermDTO } from '../../shared/types.js'
import { ledger } from './ledger.service.js'
import { date } from './calendar.service.js'
import { activeTerm } from './participation.service.js'

const where = ' where term_id=? and module_code=? and user_id=? and week_start_date=?'
function text(value: unknown, max: number, optional = false) {
  if (optional && value === undefined) return ''
  check(
    typeof value === 'string' &&
      !value.includes('\0') &&
      Array.from(value).length <= max &&
      (optional || value.trim()),
  )
  return value.trim()
}
function status(value: unknown) {
  check(value === 'COMMENT' || value === 'FOLLOWING' || value === 'RESOLVED')
  return value
}
function student(c: Ctx, b: Row, fallback?: number) {
  const userId = id(b.userId ?? b.targetUserId ?? fallback)
  check(b.targetUserId === undefined || id(b.targetUserId) === userId, 'FORBIDDEN', 403)
  return userId
}
function checkWeek(
  c: Ctx,
  termId: number,
  moduleCode: string,
  userId: number,
  weekStart: string,
  write: boolean,
) {
  found(c.db.one('select id from users where ' + visible + ' and id=?', userId))
  if (write) activeTerm(c, termId)
  const w = found(
    ledger(c, termId, moduleCode, userId, false).weeks.find((x) => x.weekStart === weekStart),
  )
  const started = weekStart <= date(c.now)
  if (write) {
    check(started, 'FUTURE_WEEK', 409)
    check(w.participating, 'NOT_PARTICIPATING', 409)
  }
  return started && w.participating
}
export function followupRole(c: Ctx, m: string) {
  return isModuleDirector(c.actor, m) ? 'DIRECTOR' : c.actor.isCoach ? 'COACH' : null
}
function timeline(c: Ctx, t: number, m: string, u: number, w: string, writable: boolean): ReviewDTO {
  const args = [t, m, u, w]
  const reflection = c.db.one(
    'select id,summary,blockers,next_adjustments,revision,created_at,updated_at from weekly_reflections' +
      where,
    ...args,
  ) as ReflectionDTO | undefined
  const followups = c.db.all<Omit<FollowupDTO, 'canEdit'>>(
    `select f.id,author_id,u.display_name author_name,author_role,followup_status,content,revision,f.created_at,f.updated_at from weekly_followups f join users u on u.id=f.author_id` +
      where +
      ' order by f.id',
    ...args,
  )
  return {
    reflection: reflection ?? null,
    followups: followups.map((f) => ({
      ...f,
      canEdit: writable && f.authorId === c.actor.id && !!followupRole(c, m),
    })),
  }
}
export function review(
  c: Ctx,
  b: Row,
  t: TermDTO,
  m: string,
  w: string,
  action: 'read' | 'reflect' | 'comment',
) {
  const authorRole = followupRole(c, m)
  if (action === 'comment') check(authorRole, 'FORBIDDEN', 403)
  const u = student(c, b, action === 'comment' ? undefined : c.actor.id)
  if (action === 'read') check(u === c.actor.id || canInspectModule(c.actor, m), 'FORBIDDEN', 403)
  if (action === 'reflect') check(u === c.actor.id && c.actor.isStudent, 'FORBIDDEN', 403)
  const eligible = checkWeek(c, t.id, m, u, w, action !== 'read')
  const key = { termId: t.id, moduleCode: m, userId: u, weekStartDate: w }
  const { db, now } = c
  if (action === 'reflect') {
    const old = db.one('select id,revision from weekly_reflections' + where, t.id, m, u, w)
    const current = old?.revision ?? 0
    check((b.revision === undefined && !old) || b.revision === current, 'VERSION_CONFLICT', 409, {
      revision: current,
    })
    const data = {
      summary: text(b.summary, 2000),
      blockers: text(b.blockers, 1000, true),
      nextAdjustments: text(b.nextAdjustments, 1000, true),
      revision: current + 1,
      updatedAt: now,
    }
    const record = old?.id ?? db.insert('weekly_reflections', { ...key, ...data, createdAt: now })
    if (old) db.update('weekly_reflections', data, 'id=?', record)
    audit(c, 'REFLECTION_SAVE', 'reflection', record, { ...key, revision: data.revision })
  } else if (action === 'comment') {
    const followupStatus = status(b.followupStatus === undefined ? 'COMMENT' : b.followupStatus)
    const record = db.insert('weekly_followups', {
      ...key,
      authorId: c.actor.id,
      authorRole,
      content: text(b.content, 2000),
      followupStatus,
      createdAt: now,
      updatedAt: now,
    })
    audit(c, 'FOLLOWUP_CREATE', 'followup', record, { ...key, authorRole, followupStatus, revision: 1 })
  }
  return timeline(c, t.id, m, u, w, eligible && t.isCurrent && !t.isArchived)
}
export function amend(c: Ctx, m: string, record: number, b: Row) {
  check(followupRole(c, m), 'FORBIDDEN', 403)
  const old = found(c.db.one('select * from weekly_followups where module_code=? and id=?', m, record))
  check(old.authorId === c.actor.id && student(c, b, old.userId) === old.userId, 'FORBIDDEN', 403)
  check(
    (b.termId === undefined || id(b.termId) === old.termId) &&
      (b.weekStart === undefined || b.weekStart === old.weekStartDate),
  )
  const eligible = checkWeek(c, old.termId, m, old.userId, old.weekStartDate, true)
  check(b.revision === old.revision, 'VERSION_CONFLICT', 409, { revision: old.revision })
  check(b.content !== undefined || b.followupStatus !== undefined)
  const data = {
    content: b.content === undefined ? old.content : text(b.content, 2000),
    followupStatus: b.followupStatus === undefined ? old.followupStatus : status(b.followupStatus),
    updatedAt: c.now,
    revision: old.revision + 1,
  }
  c.db.update('weekly_followups', data, 'id=?', record)
  audit(c, 'FOLLOWUP_UPDATE', 'followup', record, {
    termId: old.termId,
    moduleCode: m,
    userId: old.userId,
    weekStartDate: old.weekStartDate,
    revision: data.revision,
    previousStatus: old.followupStatus,
    followupStatus: data.followupStatus,
  })
  return timeline(c, old.termId, m, old.userId, old.weekStartDate, eligible)
}
