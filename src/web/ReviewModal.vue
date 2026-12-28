<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import axios from 'axios'
import Modal from './Modal.vue'
import Feedback from './Feedback.vue'
import { feedbackLabels, additional, statuses, type ReviewContext } from './reviews'
import { useSession, request, toast, problem, dateTime } from './session'
import type { WeeklyReviewDTO, ReviewDTO, FollowupDTO, FollowupStatus } from '../shared/types'
const { context: c } = defineProps<{ context: ReviewContext }>()
const emit = defineEmits<{ close: [] }>()
const s = useSession(),
  actor = s.user!,
  { termId, moduleCode, weekStart, target } = c
const base = '/workbench/' + moduleCode,
  week = base + '/week/' + weekStart
const historical =
  c.historyOnly ||
  s.isReadOnly ||
  s.current?.id !== termId ||
  (actor.id === target.id && !actor.isStudent)
const active = !historical
const self = c.participating && active && actor.isStudent && actor.id === target.id
const comment =
  c.participating && active && (actor.isCoach || actor.enabledDirectorModules?.includes(moduleCode))
const invalid = ref(false),
  busy = ref(false),
  error = ref(''),
  conflict = ref(false)
watch(
  () =>
    !c.valid() ||
    s.user?.id !== actor.id ||
    !s.modules.some((m) => m.moduleCode === moduleCode && m.isEnabled) ||
    (active && s.current?.id !== termId) ||
    (self && !s.user?.isStudent) ||
    (comment && !s.user?.isCoach && !s.user?.enabledDirectorModules?.includes(moduleCode)),
  (v) => {
    if (v) invalid.value = true
  },
  { immediate: true, flush: 'sync' },
)
const blocked = computed(() => invalid.value || busy.value || conflict.value || s.syncing)
const data = ref<ReviewDTO>(),
  summary = ref(''),
  blockers = ref(''),
  discoveries = ref(''),
  nextAdjustments = ref('')
const editing = ref<FollowupDTO>(),
  content = ref(''),
  status = ref<FollowupStatus>('COMMENT')
const fields = ref({ observation: '', appreciation: '', question: '', suggestedNextStep: '' }),
  checkin = ref('')
const written = computed(
  () => !!content.value.trim() || Object.values(fields.value).some((x) => x.trim()),
)
function finish(item: FollowupDTO) {
  edit(item)
  status.value = 'RESOLVED'
  void run('comment')
}
function edit(item?: FollowupDTO) {
  editing.value = item
  content.value = item ? additional(item) : ''
  for (const k of Object.keys(fields.value) as (keyof typeof feedbackLabels)[])
    fields.value[k] = item?.[k] || ''
  checkin.value = item?.nextCheckinDate || ''
  status.value = item?.followupStatus ?? 'COMMENT'
}
// 草稿版本只随首次读取或本人成功保存的心得推进，不能取自评语回执。
const reflectionRevision = ref(0)
function bindReflection(r: ReviewDTO) {
  reflectionRevision.value = r.reflection?.revision ?? 0
  summary.value = r.reflection?.summary ?? ''
  discoveries.value = r.reflection?.discoveries || ''
  blockers.value = r.reflection?.blockers ?? ''
  nextAdjustments.value = r.reflection?.nextAdjustments ?? ''
}
async function read() {
  const query = { termId, userId: target.id }
  const r = historical
    ? ((await request<WeeklyReviewDTO[]>(base + '/reviews', 'GET', query)).find(
        (item) => item.weekStart === weekStart,
      ) ?? { reflection: null, followups: [] })
    : await request<ReviewDTO>(week + '/review', 'GET', query)
  data.value = r
  if (!conflict.value) bindReflection(r)
}
async function run(action: 'read' | 'reflect' | 'comment') {
  if (action !== 'read' && blocked.value) return
  busy.value = true
  error.value = ''
  try {
    if (action === 'read') return await read()
    if (action === 'reflect') {
      data.value = await request<ReviewDTO>(week + '/reflection', 'PUT', {
        termId,
        summary: summary.value,
        blockers: blockers.value,
        discoveries: discoveries.value,
        nextAdjustments: nextAdjustments.value,
        revision: reflectionRevision.value,
      })
      bindReflection(data.value)
      toast('本周心得复盘已保存')
    } else {
      const item = editing.value
      const payload = {
        termId,
        ...fields.value,
        nextCheckinDate: checkin.value || null,
        content: content.value,
        followupStatus: status.value,
      }
      const response = item
        ? await request<ReviewDTO>(base + '/followups/' + item.id, 'PATCH', {
            ...(s.features?.reflectionsEnabled ? payload : { termId, followupStatus: 'RESOLVED' }),
            revision: item.revision,
          })
        : await request<ReviewDTO>(week + '/followups', 'POST', { ...payload, userId: target.id })
      data.value!.followups = response.followups
      edit()
      toast('评语已留档（仅系统内可见，不推送企微群）')
    }
    if (c.valid()) c.refresh()
  } catch (e) {
    error.value = problem(e)
    if (axios.isAxiosError(e)) {
      if (
        [403, 404].includes(e.response?.status ?? 0) ||
        ['NOT_PARTICIPATING', 'TERM_READ_ONLY', 'MODULE_DISABLED'].includes(e.response?.data.code)
      )
        invalid.value = true
      if (e.response?.data.code === 'VERSION_CONFLICT') {
        conflict.value = true
        try {
          await read()
        } catch {
          error.value += ' 最新记录读取失败，请复制后重新打开。'
        }
      }
    }
  } finally {
    busy.value = false
  }
}
void run('read')
</script>
<template>
  <Modal
    :title="target.displayName + ' · ' + c.weekLabel + ' · 心得与评语'"
    :invalid="invalid"
    @close="emit('close')"
  >
    <p class="text-xs text-slate-500">
      {{ s.terms.find((t) => t.id === termId)?.name }} · {{ target.title }} ·
      {{ s.modules.find((m) => m.moduleCode === moduleCode)?.moduleName }} · {{ weekStart }}
    </p>
    <p v-if="error" class="hint text-rose-700" role="alert">{{ error }}</p>
    <p class="hint" v-if="historical">历史复盘与评语仅供查看</p>
    <p class="hint" v-else-if="!c.participating">未参与周 · 历史复盘与评语仅供查看</p>
    <template v-if="data">
      <section class="space-y-2">
        <h4 class="font-bold">
          📝 本周心得复盘
          <small class="font-normal text-slate-500" v-if="data.reflection"
            >更新于 {{ dateTime(data.reflection.updatedAt) }}</small
          >
        </h4>
        <template v-if="self && s.features?.reflectionsEnabled">
          <label class="block"
            >本周我创造了什么成果？<textarea
              v-model="summary"
              class="field"
              maxlength="2000"
              :readonly="busy"
              placeholder="必填，最多 2000 字"
            />
          </label>
          <label class="block"
            >我的行动与承诺还有什么差距？<textarea
              v-model="blockers"
              class="field"
              maxlength="1000"
              :readonly="busy"
            />
          </label>
          <label class="block"
            >我发现了哪些可以改变的行为或方法？<textarea
              class="field"
              maxlength="1000"
              :readonly="busy"
              v-model="discoveries"
            /></label
          ><label class="block"
            >下周我选择采取什么行动、需要哪些支持？<textarea
              v-model="nextAdjustments"
              class="field"
              maxlength="1000"
              :readonly="busy"
            />
          </label>
          <p class="text-xs text-indigo-700">
            💡 周末封存后仍可补充或更新心得复盘，不会改变已封存任务与考核得分。
          </p>
          <button
            type="button"
            class="primary"
            :disabled="blocked || !summary.trim()"
            @click="run('reflect')"
          >
            保存心得复盘
          </button>
        </template>
        <div
          v-if="!self || conflict || !s.features?.reflectionsEnabled"
          class="bg-slate-50 rounded-lg p-3 space-y-2 text-xs whitespace-pre-wrap"
        >
          <strong v-if="conflict">服务器最新保存的心得 · 请与上方草稿对比</strong>
          <template v-if="data.reflection">
            <p>本周我创造了什么成果？ · {{ data.reflection.summary }}</p>
            <p>我的行动与承诺还有什么差距？ · {{ data.reflection.blockers || '—' }}</p>
            <p>我发现了哪些可以改变的行为或方法？ {{ data.reflection.discoveries || '—' }}</p>
            <p>
              下周我选择采取什么行动、需要哪些支持？ · {{ data.reflection.nextAdjustments || '—' }}
            </p>
          </template>
          <p v-else>该学员本周暂未填写心得复盘</p>
        </div>
      </section>
      <h4 class="font-bold border-t pt-3">💬 跟进评语留档 · {{ data.followups.length }} 条</h4>
      <div v-for="f in data.followups" :key="f.id" class="border-l-2 pl-3 space-y-1 text-xs">
        <div class="flex gap-2 items-center flex-wrap">
          <b>{{ f.authorName }}</b>
          <span class="badge" :class="f.authorRole === 'COACH' ? 'bg-cyan-50 text-cyan-700' : ''">{{
            f.authorRole === 'COACH' ? '教练' : '板块总监'
          }}</span>
          <span
            class="badge"
            :class="{
              'bg-amber-50 text-amber-800': f.followupStatus === 'FOLLOWING',
              'bg-emerald-50 text-emerald-700': f.followupStatus === 'RESOLVED',
            }"
            >{{ statuses[f.followupStatus] }}</span
          >
          <button
            type="button"
            v-if="s.features?.reflectionsEnabled && f.canEdit && comment && !editing"
            :disabled="blocked || written || !!checkin"
            class="btn"
            @click="edit(f)"
          >
            ✎ 编辑
          </button>
        </div>
        <button
          v-if="
            !s.features?.reflectionsEnabled &&
            comment &&
            f.canEdit &&
            f.followupStatus === 'FOLLOWING'
          "
          class="btn"
          :disabled="blocked"
          @click="finish(f)"
        >
          结束跟进</button
        ><Feedback :item="f" />
        <p class="text-slate-500">
          {{ dateTime(f.createdAt) }}
          <span v-if="f.revision > 1">已编辑 · {{ dateTime(f.updatedAt) }}</span>
        </p>
        <div :id="'edit-followup-' + f.id" />
      </div>
      <div v-if="comment && s.features?.reflectionsEnabled" id="new-followup" />
      <Teleport
        v-if="comment && s.features?.reflectionsEnabled"
        :to="editing ? '#edit-followup-' + editing.id : '#new-followup'"
        defer
      >
        <div class="space-y-2 bg-indigo-50 rounded-lg p-3">
          <label
            >跟进状态<select class="field" v-model="status" :disabled="busy">
              <option v-for="(name, key) in statuses" :key="key" :value="key">{{ name }}</option>
            </select></label
          >
          <label class="block" v-for="(label, k) in feedbackLabels" :key="k"
            >{{ label
            }}<textarea
              class="field"
              maxlength="1000"
              rows="2"
              :readonly="busy"
              v-model="fields[k]"
            />
          </label>
          <label class="block"
            >后续沟通日期<input class="field" type="date" v-model="checkin" :readonly="busy"
          /></label>
          <label class="block"
            >跟进评语<textarea
              class="field"
              v-model="content"
              maxlength="2000"
              :readonly="busy"
              placeholder="仅系统内可见，不推送企微群"
            />
          </label>
          <button
            type="button"
            class="primary"
            :disabled="blocked || !written"
            @click="run('comment')"
          >
            {{ editing ? '保存评语修改' : '新增跟进评语' }}
          </button>
          <button type="button" v-if="editing" class="btn ml-2" :disabled="busy" @click="edit()">
            取消编辑
          </button>
        </div>
      </Teleport>
    </template>
    <p v-else-if="busy">正在读取复盘…</p>
  </Modal>
</template>
