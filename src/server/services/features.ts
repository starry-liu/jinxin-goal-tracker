import type { ClassFeatures } from '../../shared/types.js'
import { check, found, type Ctx } from '../core.js'
export function features(c: Ctx, t: number) {
  return found(c.db.one('select * from term_features where term_id=?', t)) as ClassFeatures
}
export function requireFeature(
  c: Ctx,
  t: number,
  key:
    | 'partnersEnabled'
    | 'supportEnabled'
    | 'momentsEnabled'
    | 'reflectionsEnabled'
    | 'journeyEnabled',
) {
  check(features(c, t)[key], 'FEATURE_DISABLED', 403)
}
