import { audit, check, found, id, str, type Ctx, type Row } from '../core.js'
import {
  modules,
  type ModuleCode,
  type CultureContext,
  type CultureDTO,
  type GrowthVisionDTO,
  type ModulePromptDTO,
} from '../../shared/types.js'
import { date, at, day } from './calendar.service.js'
import { activeTerm } from './participation.service.js'
export function text(value: unknown, max = 5000) {
  check(typeof value === 'string' && value.length <= max)
  return value.trim()
}
export function bool(v: unknown) {
  check(typeof v === 'boolean')
  return v
}
export function validDate(d: string) {
  check(
    typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(at(d)) && date(at(d)) === d,
  )
  return d
}
export function allowOnly(b: Row, fields: string[]) {
  check(Object.keys(b).every((k) => fields.includes(k)))
}
export function brand(c: Ctx, b?: Row) {
  const keys = ['title', 'subtitle', 'slogan']
  if (b) {
    allowOnly(b, keys)
    for (const key of keys)
      if (key in b)
        c.db.update(
          'system_settings',
          { value: key === 'title' ? str(b[key], 150) : text(b[key], 500), updatedAt: c.now },
          'key=?',
          'brand_' + key,
        )
    audit(c, 'BRAND_UPDATED', 'settings', 'brand', { fields: Object.keys(b) })
  }
  const values = new Map(
    c.db
      .all(
        "select key,value from system_settings where key in ('brand_title','brand_subtitle','brand_slogan')",
      )
      .map((r) => [r.key, r.value]),
  )
  return {
    title: values.get('brand_title'),
    subtitle: values.get('brand_subtitle'),
    slogan: values.get('brand_slogan'),
  }
}
export function cultureContext(c: Ctx, term?: Row | null): CultureContext {
  const common = brand(c)
  if (!term) return { brand: common, culture: null, journey: null }
  const today = date(c.now),
    totalDays = (at(term.endDate) - at(term.startDate)) / day + 1,
    status = today < term.startDate ? 'UPCOMING' : today > term.endDate ? 'ENDED' : 'ACTIVE'
  const currentDay = Math.max(0, Math.min(totalDays, (at(today) - at(term.startDate)) / day + 1))
  const row = c.db.one('select * from term_cultures where term_id=?', term.id)
  const culture: CultureDTO = {
    termId: term.id,
    termCode: row?.termCode ?? '',
    teamNickname: row?.teamNickname ?? '',
    teamManifesto: row?.teamManifesto ?? '',
    sharedVision: row?.sharedVision ?? '',
    partnerLabel: row?.partnerLabel || '成长伙伴',
    milestones: c.db.all(
      'select * from term_milestones where term_id=? order by sort_order,id',
      term.id,
    ),
  }
  return { brand: common, culture, journey: { totalDays, currentDay, status } }
}
export function culture(c: Ctx, termId: number, b?: Row) {
  const { db, now } = c
  const term = found(db.one('select * from terms where id=?', termId))
  check(term.isConfirmed || c.actor.isAdmin, 'FORBIDDEN', 403)
  if (b) {
    const fields = ['termCode', 'teamNickname', 'teamManifesto', 'sharedVision', 'partnerLabel']
    allowOnly(b, [...fields, 'milestones'])
    const patch: Row = { updatedAt: now }
    for (const k of fields)
      if (k in b) patch[k] = text(b[k], ['teamManifesto', 'sharedVision'].includes(k) ? 5000 : 100)
    if (!db.update('term_cultures', patch, 'term_id=?', termId).changes)
      db.insert('term_cultures', { termId, ...patch })
    if ('milestones' in b) {
      check(Array.isArray(b.milestones) && b.milestones.length <= 20)
      const old = new Set(
        db.all('select id from term_milestones where term_id=?', termId).map((r) => r.id),
      )
      b.milestones.forEach((x: Row, i: number) => {
        check(x && typeof x === 'object' && (x.termId === undefined || x.termId === termId))
        const startDate = validDate(x.startDate),
          endDate = validDate(x.endDate ?? startDate),
          sortOrder = x.sortOrder ?? i + 1
        check(startDate <= endDate && Number.isSafeInteger(sortOrder))
        const item = {
          termId,
          title: str(x.title, 200),
          startDate,
          endDate,
          sortOrder,
          description: text(x.description ?? ''),
        }
        if (x.id === undefined) db.insert('term_milestones', item)
        else {
          check(old.delete(id(x.id)))
          db.update('term_milestones', item, 'id=?', x.id)
        }
      })
      for (const key of old) db.run('delete from term_milestones where id=?', key)
    }
    audit(c, 'CULTURE_UPDATED', 'term', termId, { fields: Object.keys(b) })
  }
  return cultureContext(c, term)
}
const defaults = {
  career: [
    '经营、专业成果或关键协作',
    '什么变化可以验证问题已解决？',
    '推动一项流程落地，记录使用后的变化。',
  ],
  family: [
    '自主选择陪伴或沟通目标',
    '怎样判断交流符合双方意愿？',
    '完成一次双方愿意的交流，尊重他人隐私。',
  ],
  health: [
    '选择可持续的作息、运动或生活习惯',
    '哪些日常变化能说明习惯正在形成？',
    '尝试规律作息，记录自己的感受。',
  ],
  inspiration: [
    '表达愿景、支持他人或参与公共服务',
    '这次合作为对方带来了什么实际帮助？',
    '协助同伴解决具体问题，不公开联系人。',
  ],
}
export function prompts(c: Ctx, moduleCode: ModuleCode, b?: Row): ModulePromptDTO {
  check(modules.includes(moduleCode))
  const [goalPrompt, criteriaPrompt, example] = defaults[moduleCode]
  const saved = c.db.one(
    'select goal_prompt,criteria_prompt,example,prompts_enabled from module_prompts where module_code=?',
    moduleCode,
  )
  const item = { goalPrompt, criteriaPrompt, example, promptsEnabled: true, ...saved }
  if (b) {
    allowOnly(b, Object.keys(item))
    if ('promptsEnabled' in b) item.promptsEnabled = bool(b.promptsEnabled)
    for (const k of ['goalPrompt', 'criteriaPrompt', 'example'] as const)
      if (k in b) item[k] = text(b[k])
    const data = { ...item, updatedAt: c.now }
    if (saved) c.db.update('module_prompts', data, 'module_code=?', moduleCode)
    else c.db.insert('module_prompts', { moduleCode, ...data })
    audit(c, 'PROMPTS_UPDATED', 'module', moduleCode, { fields: Object.keys(b) })
  }
  return { moduleCode, ...item }
}
export function vision(c: Ctx, termId: number, b?: Row): GrowthVisionDTO {
  check(c.actor.isStudent, 'FORBIDDEN', 403)
  const userId = c.actor.id
  const current = c.db.one(
    'select * from growth_visions where term_id=? and user_id=?',
    termId,
    userId,
  ) as GrowthVisionDTO | undefined
  const old = current ?? {
    termId,
    userId,
    revision: 0,
    updatedAt: null,
    content: '',
    sharedWithPartner: false,
    shareRevision: 0,
  }
  if (!b) return old
  activeTerm(c, termId)
  allowOnly(b, ['termId', 'revision', 'content', 'sharedWithPartner', 'shareRevision'])
  check('content' in b || 'sharedWithPartner' in b)
  const content = 'content' in b ? text(b.content) : old.content
  const contentChanged = content !== old.content
  const sharedWithPartner = 'sharedWithPartner' in b ? bool(b.sharedWithPartner) : old.sharedWithPartner
  const shareChanged = sharedWithPartner !== old.sharedWithPartner
  if (contentChanged) check(b.revision === old.revision, 'VERSION_CONFLICT', 409, old)
  if (shareChanged) {
    // Legacy clients can grant once or revoke. Reopening always requires fresh consent.
    const legacy =
      b.shareRevision === undefined &&
      b.revision !== undefined &&
      (!sharedWithPartner || old.shareRevision === 0)
    check(legacy || b.shareRevision === old.shareRevision, 'VERSION_CONFLICT', 409, old)
  }
  if (!contentChanged && !shareChanged) return old
  const next = {
    termId,
    userId,
    revision: old.revision + Number(contentChanged),
    updatedAt: c.now,
    content,
    sharedWithPartner,
    shareRevision: old.shareRevision + Number(shareChanged),
  }
  if (current) c.db.update('growth_visions', next, 'term_id=? and user_id=?', termId, userId)
  else c.db.insert('growth_visions', next)
  audit(c, 'VISION_UPDATED', 'user', userId, {
    termId,
    revision: next.revision,
    shareRevision: next.shareRevision,
    sharedWithPartner: next.sharedWithPartner,
  })
  return next
}
