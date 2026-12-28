<script setup lang="ts">
import { ref, computed } from 'vue'
import axios from 'axios'
import type {
  GoalDTO,
  GoalLocator,
  OutcomeDTO,
  WeeklyReviewDTO,
  GoalOutcomeDTO,
} from '../shared/types'
import Modal from './Modal.vue'
import { results } from './growth'
import { dateTime, useSession, request, toast, warn } from './session'
const p = defineProps<{
  goal: GoalDTO
  level: GoalLocator['goalLevel']
  period: string
  userId: number
  invalid?: boolean
}>()
const emit = defineEmits<{ close: []; refresh: [] }>()
const s = useSession(),
  { code, termId } = s,
  { userId } = p,
  self = userId === s.user!.id
const base = '/workbench/' + code,
  loc = { termId, goalId: p.goal.id, goalLevel: p.level, periodKey: p.period },
  query = { ...loc, userId }
const can = computed(
  () => !s.isReadOnly && s.current?.id === termId && (self ? s.user?.isStudent : s.director),
)
const item = ref<GoalOutcomeDTO>(),
  draft = ref<OutcomeDTO>(),
  reason = ref(''),
  reviews = ref<WeeklyReviewDTO[]>([]),
  history = ref<OutcomeDTO[]>(),
  latest = ref<OutcomeDTO>(),
  busy = ref(false)
async function load() {
  const g = await request<GoalOutcomeDTO>(base + '/outcomes', 'GET', query)
  item.value = g
  draft.value = { ...g.currentOutcome }
  if (self)
    reviews.value = (await request<WeeklyReviewDTO[]>(base + '/reviews', 'GET', { termId })).filter(
      (w) => w.reflection,
    )
}
load().catch(warn)
async function share(kind: 'GOAL' | 'OUTCOME') {
  const g = item.value!,
    r = kind === 'GOAL' ? g : g.currentOutcome
  busy.value = true
  try {
    const grant = await request<{ sharedWithPartner: boolean; shareRevision: number }>(
      base + '/sharing',
      'PATCH',
      { ...loc, kind, sharedWithPartner: !r.sharedWithPartner, shareRevision: r.shareRevision },
    )
    r.sharedWithPartner = grant.sharedWithPartner
    r.shareRevision = grant.shareRevision
    emit('refresh')
    toast('共享授权已更新')
  } catch (e) {
    warn(e)
    item.value = await request<GoalOutcomeDTO>(base + '/outcomes', 'GET', query).catch(
      () => undefined,
    )
  } finally {
    busy.value = false
  }
}
async function logs() {
  try {
    history.value = (
      await request<{ versions: OutcomeDTO[] }>(base + '/outcomes/history', 'GET', query)
    ).versions.reverse()
  } catch (e) {
    warn(e)
  }
}
async function save() {
  const {
    revision,
    outcomeStatus,
    actualOutcome,
    actualValue,
    actualUnit,
    occurredDate,
    evidenceNote,
    nextStepNote,
    reflectionWeekStart,
  } = draft.value!
  try {
    await request(base + '/outcomes', 'PUT', {
      ...loc,
      revision,
      outcomeStatus,
      actualOutcome,
      actualValue: actualValue == null || String(actualValue) === '' ? null : actualValue,
      actualUnit,
      occurredDate: occurredDate || null,
      evidenceNote,
      nextStepNote,
      reflectionWeekStart,
      ...(self ? {} : { targetUserId: userId, reason: reason.value }),
    })
    emit('refresh')
    toast('真实成果已记录，不改变打卡进度')
  } catch (e) {
    if (axios.isAxiosError(e) && e.response?.data.code === 'VERSION_CONFLICT')
      latest.value = e.response.data.data
    throw e
  }
}
</script>
<template>
  <Modal
    title="真实成果观察"
    :save="can && draft ? save : undefined"
    ok="保存成果"
    :invalid="invalid || p.userId !== userId || s.code !== code || s.termId !== termId"
    :disabled="busy || !!latest || (!self && !reason.trim())"
    @close="emit('close')"
  >
    <div class="hint">
      <b>{{ level }} {{ period }} · {{ goal.content }}</b>
      <p>{{ goal.successCriteria }} {{ goal.targetValue ?? '' }}{{ goal.targetUnit }}</p>
      成果与行动完成率独立，记录不改变成绩。
    </div>
    <template v-if="item && draft">
      <div v-if="self && can" class="actions">
        <button
          type="button"
          v-for="k in ['GOAL', 'OUTCOME'] as const"
          :key="k"
          class="btn"
          :disabled="
            (!s.features?.partnersEnabled &&
              !(k === 'GOAL' ? item.sharedWithPartner : item.currentOutcome.sharedWithPartner)) ||
            busy ||
            (k === 'OUTCOME' && !draft.revision)
          "
          :aria-pressed="
            k === 'GOAL' ? item.sharedWithPartner : item.currentOutcome.sharedWithPartner
          "
          @click="share(k)"
        >
          {{
            (k === 'GOAL' ? item.sharedWithPartner : item.currentOutcome.sharedWithPartner)
              ? '停止共享'
              : '共享'
          }}{{ k === 'GOAL' ? '此承诺' : '此成果' }}给{{ s.partnerLabel }}</button
        ><small v-if="!draft.revision">保存成果后可单独开启成果共享</small>
      </div>
      <div v-if="item.sealedOutcome" class="inset-card">
        <b>封存时点结果 · {{ results[item.sealedOutcome.outcomeStatus] }}</b>
        <p>
          {{ item.sealedOutcome.actualOutcome }} {{ item.sealedOutcome.actualValue ?? ''
          }}{{ item.sealedOutcome.actualUnit }}
        </p>
        {{ dateTime(item.sealedOutcome.recordedAt) }} ·
        {{ item.currentOutcome.timing === 'POST_SEAL' ? '封存后补充' : '晚到成果可补充' }}
      </div>
      <p v-if="draft.revision" class="text-xs">
        当前记录 · {{ dateTime(draft.recordedAt) }} ·
        {{ draft.authorRole === 'DIRECTOR' ? '总监' : '学员' }} #{{ draft.recordedBy }}
      </p>
      <fieldset :disabled="!can" class="space-y-2 min-w-0">
        <label
          >成果状态<select class="field" v-model="draft.outcomeStatus">
            <option v-for="(v, k) in results" :value="k" :key="k">{{ v }}</option>
          </select></label
        >
        <label class="block"
          >实际成果说明<textarea class="field" v-model="draft.actualOutcome" maxlength="5000" />
        </label>
        <div class="grid grid-cols-2 gap-2">
          <label
            >实际数值<input
              class="field"
              type="number"
              step="any"
              v-model.number="draft.actualValue" /></label
          ><label>实际单位<input class="field" maxlength="50" v-model="draft.actualUnit" /></label>
        </div>
        <label class="block"
          >实际发生日期<input class="field" type="date" v-model="draft.occurredDate"
        /></label>
        <label class="block"
          >证据说明<textarea class="field" maxlength="5000" v-model="draft.evidenceNote" />
        </label>
        <label class="block"
          >下一步调整<textarea class="field" maxlength="5000" v-model="draft.nextStepNote" />
        </label>
        <label v-if="self" class="block"
          >关联本人复盘<select class="field" v-model="draft.reflectionWeekStart">
            <option :value="null">不关联</option>
            <option v-for="w in reviews" :key="w.weekStart" :value="w.weekStart">
              {{ w.weekLabel }} · {{ w.weekStart }}
            </option>
          </select></label
        >
        <label v-if="!self && can"
          >总监修订原因<input class="field" required v-model="reason"
        /></label>
      </fieldset>
      <div v-if="latest" class="hint">
        服务器最新成果 · {{ results[latest.outcomeStatus] }} {{ latest.actualOutcome }}
        {{ latest.actualValue ?? '' }}{{ latest.actualUnit }} {{ latest.occurredDate }}
        {{ latest.evidenceNote }} {{ latest.nextStepNote }} {{ latest.reflectionWeekStart }}
      </div>
      <button type="button" class="btn" v-if="draft.revision" @click="logs">
        查看成果历史流水
      </button>
      <p v-for="v in history" :key="v.revision" class="inset-card">
        v{{ v.revision }} · {{ dateTime(v.recordedAt) }} · #{{ v.recordedBy }}
        {{ v.timing === 'POST_SEAL' ? '封存后补充' : '' }} {{ results[v.outcomeStatus] }}
        {{ v.actualOutcome }} {{ v.actualValue ?? '' }}{{ v.actualUnit }} {{ v.evidenceNote }}
        {{ v.nextStepNote }}
      </p>
    </template></Modal
  >
</template>
