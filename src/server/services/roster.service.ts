import {
  audit,
  canReorderRoster,
  check,
  hash,
  id,
  member,
  visible,
  type Ctx,
  type Row,
} from '../core.js'
import type { RosterDTO } from '../../shared/types.js'
export function rosterView(c: Ctx): RosterDTO {
  check(canReorderRoster(c.actor), 'FORBIDDEN', 403)
  const rows = c.db.all(
    'select id,display_name,title,avatar_bg,sort_order,session_version from users where ' +
      visible +
      ' order by sort_order,id',
  )
  const version = c.db.one("select max(id) v from audit_logs where action='ROSTER_ORDER'")?.v
  return {
    rosterVersion: hash([version, rows]),
    students: rows.map((r) => ({ ...member(r), sortOrder: r.sortOrder })),
  }
}
export function reorder(c: Ctx, b: Row) {
  const before = rosterView(c)
  check(b.rosterVersion === before.rosterVersion, 'VERSION_CONFLICT', 409)
  check(Array.isArray(b.userIds))
  const ids: number[] = b.userIds.map(id)
  check(
    ids.length === before.students.length &&
      new Set(ids).size === ids.length &&
      before.students.every((s) => ids.includes(s.id)),
  )
  ids.forEach((u, i) => c.db.run('update users set sort_order=? where id=?', (i + 1) * 10, u))
  audit(c, 'ROSTER_ORDER', 'roster', 'all', { before: before.students.map((x) => x.id), after: ids })
  return rosterView(c)
}
