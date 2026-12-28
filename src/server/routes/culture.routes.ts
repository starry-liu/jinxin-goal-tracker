import type { Register } from '../app.js'
import { check, found, id } from '../core.js'
import { brand, culture, prompts, vision, allowOnly } from '../services/culture.service.js'

export function cultureRoutes(r: Register) {
  r('GET', '/admin/brand', (c) => brand(c))
  r('PUT', '/admin/brand', (c, b) => brand(c, b))
  r('GET', '/terms/:termId/culture', (c, b, p) => culture(c, id(p.termId)))
  r('PUT', '/admin/terms/:termId/culture', (c, b, p) => culture(c, id(p.termId), b))
  r('GET', '/modules/:moduleCode/prompts', (c, b, p) => prompts(c, p.moduleCode))
  r('PUT', '/admin/modules/:moduleCode/prompts', (c, b, p) => prompts(c, p.moduleCode, b))
  for (const method of ['GET', 'PUT'] as const)
    r(method, '/growth-vision', (c, b) => {
      check(
        c.actor.isStudent && b.userId === undefined && b.targetUserId === undefined,
        'FORBIDDEN',
        403,
      )
      if (method === 'GET') allowOnly(b, ['termId'])
      const t = found(
        c.db.one(
          'select id from terms where is_confirmed=1 and ' +
            (b.termId === undefined ? 'is_current=1' : 'id=?'),
          ...(b.termId === undefined ? [] : [id(b.termId)]),
        ),
      )
      return vision(c, t.id, method === 'PUT' ? b : undefined)
    })
}
