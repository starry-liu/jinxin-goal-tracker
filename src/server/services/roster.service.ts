import {
  audit,
  canReorderRoster,
  check,
  hash,
  id,
  member,
  classId,
  type Ctx,
  type Row,
} from '../core.js'
import type { RosterDTO } from '../../shared/types.js'
export function rosterView(c: Ctx): RosterDTO {
  check(canReorderRoster(c.actor), 'FORBIDDEN', 403)
  const t = classId(c)
  const rows = c.db.all(
    "select id,display_name,title,avatar_bg,sort_order,session_version from class_users where term_id=? and member_status='ACTIVE' and status='ACTIVE' and is_student=1 order by sort_order,id",
    t,
  )
  const version = c.db.one(
    "select max(id) v from audit_logs where action='ROSTER_ORDER' and target_id=?",
    String(t),
  )?.v
  return {
    rosterVersion: hash([t, version, rows]),
    students: rows.map((r) => ({ ...member(r), sortOrder: r.sortOrder })),
  }
}
export function reorder(c: Ctx, b: Row) {
  const before = rosterView(c)
  const termId = classId(c)
  check(!c.db.one('select is_archived from terms where id=?', termId)?.isArchived, 'TERM_READ_ONLY', 409)
  check(b.rosterVersion === before.rosterVersion, 'VERSION_CONFLICT', 409)
  check(Array.isArray(b.userIds))
  const ids: number[] = b.userIds.map(id)
  check(
    ids.length === before.students.length &&
      new Set(ids).size === ids.length &&
      before.students.every((s) => ids.includes(s.id)),
  )
  ids.forEach((u, i) =>
    c.db.run(
      'update term_members set sort_order=?,revision=revision+1,updated_at=? where term_id=? and user_id=?',
      (i + 1) * 10,
      new Date(c.now).toISOString(),
      termId,
      u,
    ),
  )
  audit(c, 'ROSTER_ORDER', 'roster', classId(c), {
    termId,
    before: before.students.map((x) => x.id),
    after: ids,
  })
  return rosterView(c)
}
