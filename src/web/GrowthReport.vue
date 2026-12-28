<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import type { MemberDTO, OutcomeProgressDTO, SupportQueueDTO } from '../shared/types'
import { request, download, useSession, warn, dateTime } from './session'
import { results, useRead } from './growth'
import SupportModal from './SupportModal.vue'
const p = defineProps<{
  scope: string
  view: string
  version: number
  people: (MemberDTO & { memberStatus: string | null; accountStatus: string })[]
  week: string
}>()
defineEmits<{ review: [id: number] }>()
const s = useSession(),
  { termId, code } = s,
  path = '/reports/' + code,
  selected = ref(0),
  filter = ref(''),
  support = ref<{ record?: number }>()
const { data, load, loading } = useRead(async () =>
  p.view === 'outcomes'
    ? {
        progress: await request<OutcomeProgressDTO>(path + '/outcomes', 'GET', {
          termId,
          scope: p.scope,
          userId: selected.value || undefined,
        }),
      }
    : {
        queue: await request<SupportQueueDTO[]>(path + '/support-queue', 'GET', {
          termId,
          focusWeek: p.week,
        }),
      },
)
watch(
  () => p.version,
  () => load(),
)
watch(selected, () => {
  data.value = undefined
  void load()
})
const levels = { L1: '本期承诺', L2: '月度承诺', L3: '每周承诺' }
const metrics = {
  totalGoals: '总目标数',
  recordedCount: '已记录',
  achievedCount: '已达成',
  partialCount: '部分达成',
  notYetCount: '尚未达成',
  pendingConfirmCount: '待确认',
  unrecordedCount: '未记录',
  sealTimeCount: '封存时已记录',
  postSealCount: '封存后补充',
}
const categories = { NEEDS_ACTION: '需要行动', SUPPORT_ARRANGED: '已安排支持', COMPLETED: '已完成' }
const reasons = {
  OVERDUE_UNSUBMITTED: '逾期未交',
  MAKEUP_EXPIRING: '补交临期',
  CONSECUTIVE_OVERDUE: '连续欠项',
  PAST_TASK_OVERDUE: '往日欠项',
  TODAY_CUTOFF_SOON: '今日临期',
}
const quick = ref('')
const actionNames = {
  UNSUBMITTED: '未提交',
  MAKEUP_UNLOCKED: '已解锁待补交',
  OVERDUE: '有逾期欠项',
  IN_PROGRESS: '进行中',
  COMPLETED: '已完成',
}
const list = computed(() =>
  data.value?.queue?.filter(
    (x) =>
      (!filter.value || x.status === filter.value) &&
      (!quick.value ||
        (quick.value === 'pending'
          ? x.supportRequestStatus === 'PENDING'
          : quick.value === 'missing'
            ? !x.submitted || x.overdue > 0
            : x.unplannedCommitmentCount > 0)),
  ),
)
</script>
<template>
  <div class="growth">
    <div class="panel">
      <div class="actions justify-between">
        <h2>
          {{ s.mod?.moduleName }} · {{ view === 'outcomes' ? '成果进展' : '待支持 · ' + week }}
        </h2>
        <button class="btn" :disabled="loading" @click="load">刷新数据</button>
      </div>
      <template v-if="view === 'outcomes'"
        ><label
          >查看范围<select class="field" v-model="selected">
            <option :value="0">当前可见学员汇总</option>
            <option
              v-for="u in people.filter((u) => s.inspect || s.user?.id === u.id)"
              :key="u.id"
              :value="u.id"
            >
              {{ u.displayName }} #{{ u.id }}
              {{
                u.memberStatus === 'EXITED'
                  ? '已退班'
                  : u.memberStatus === 'GRADUATED'
                    ? '已毕业'
                    : ''
              }}
              {{ u.accountStatus === 'DISABLED' ? '已停用' : '' }}
            </option>
          </select></label
        >
        <p v-if="data?.progress" class="text-xs">
          统计日期 {{ data.progress.asOfDate }} ·
          {{ data.progress.notice }}。分层独立统计，未记录不等于失败。
        </p>
        <button
          class="primary"
          v-if="s.inspect"
          @click="
            download(
              path + '/outcomes/export',
              s.term?.name + '-' + code + '-当前可见学员成果进展.csv',
              { termId, scope },
            ).catch(warn)
          "
        >
          导出成果进展 CSV
        </button></template
      >
      <div v-else class="actions">
        <select class="btn" aria-label="支持筛选" v-model="quick">
          <option value="">全部</option>
          <option value="pending">待回应支持</option>
          <option value="missing">行动未交或欠项</option>
          <option value="plan">待排行动提醒</option>
        </select>
        <button :class="!filter ? 'primary' : 'btn'" @click="filter = ''">全部</button
        ><button
          v-for="(v, k) in categories"
          :key="k"
          :class="filter === k ? 'primary' : 'btn'"
          @click="filter = k"
        >
          {{ v }} {{ data?.queue?.filter((x) => x.status === k).length }}
        </button>
        <button v-if="s.term?.isCurrent" class="btn" @click="support = {}">我的支持请求</button>
      </div>
    </div>
    <template v-if="data?.progress">
      <section v-if="data.progress.goals" class="panel">
        <h2>承诺与实际成果</h2>
        <p v-if="!data.progress.goals.length">暂无承诺</p>
        <article
          v-for="g in data.progress.goals"
          :key="g.goalLevel + g.periodKey + g.goalId"
          class="inset-card"
        >
          <b>{{ g.goalLevel }} {{ g.periodKey }} · {{ g.content }}</b>
          <p>
            标准 · {{ g.successCriteria || '未设文字标准' }} {{ g.targetValue ?? ''
            }}{{ g.targetUnit }}
          </p>
          <p>
            <span class="badge">{{ results[g.outcomeStatus] }}</span> {{ g.actualOutcome }}
            {{ g.actualValue ?? '' }}{{ g.actualUnit }}
            <small v-if="g.recordedAt"
              >{{ dateTime(g.recordedAt) }}
              {{ g.timing === 'POST_SEAL' ? '封存后补充' : '' }}</small
            >
          </p>
        </article>
      </section>
      <section v-for="(v, k) in levels" :key="k" class="panel">
        <h2>{{ k }} {{ v }}</h2>
        <article
          class="inset-card"
          v-for="g in data.progress.groups.filter((x) => x.goalLevel === k)"
          :key="g.periodKey"
        >
          <b>{{ g.periodKey || s.term?.name }}</b>
          <dl class="grid grid-cols-3 lg:grid-cols-9 gap-2">
            <div v-for="(name, key) in metrics" :key="key">
              <dt class="text-slate-500 text-xs">{{ name }}</dt>
              <dd class="font-bold tabular-nums text-indigo-900">{{ g[key] }}</dd>
            </div>
          </dl>
        </article>
      </section>
    </template>
    <div v-if="list" class="grid gap-3 md:grid-cols-2">
      <p class="panel" v-if="!list.length">当前分类暂无学员</p>
      <article class="panel" v-for="x in list" :key="x.user.id">
        <div class="actions justify-between">
          <h2>{{ x.user.displayName }}</h2>
          <span class="badge">{{ categories[x.status] }}</span>
        </div>
        <p>
          {{ x.submitted ? '已提交' : '未提交' }} · 行动 {{ x.done }} / {{ x.total }}
          {{ x.total ? Math.round((100 * x.done) / x.total) + '%' : '' }} · 逾期欠项
          {{ x.overdue }}
        </p>
        <div class="actions">
          <b>行动 · {{ actionNames[x.actionStatus] }}</b
          ><span
            >教练跟进 ·
            {{
              { NONE: '无', COMMENT: '反馈', FOLLOWING: '待继续支持', RESOLVED: '已结项' }[
                x.coachFollowupStatus
              ]
            }}</span
          ><span class="badge"
            >支持请求 ·
            {{
              { NONE: '无', PENDING: '待回应', RESPONDED: '已回应' }[x.supportRequestStatus]
            }}</span
          >
        </div>
        <p v-if="x.unplannedCommitmentCount" class="hint">
          尚未安排有效行动（可选完善提醒，非逾期扣分） ·
          {{ x.unplannedCommitments.map((g) => g.content).join('、') }}
        </p>
        <RouterLink
          v-if="s.features?.journeyEnabled"
          class="btn"
          :to="{
            path: '/reviews',
            query: { termId, moduleCode: code, view: 'journey', userId: x.user.id },
          }"
          >查看成长历程</RouterLink
        >
        <p v-if="x.warning" class="text-amber-800">
          {{ x.warning.reasons.map((r) => reasons[r]).join(' · ') }} {{ x.warning.suggestedAction }}
          {{
            x.warning.remainingMinutes != null ? '剩余 ' + x.warning.remainingMinutes + ' 分钟' : ''
          }}
        </p>
        <p v-if="x.following">复盘反馈 · 待继续支持</p>
        <div class="actions">
          <button v-if="x.weekStart <= s.today" class="btn" @click="$emit('review', x.user.id)">
            复盘与反馈
          </button>
          <button
            class="primary"
            v-for="r in x.requests"
            :key="r.id"
            @click="support = { record: r.id }"
          >
            {{ r.status === 'PENDING' ? '回应请求' : '查看回应' }} #{{ r.id }}
          </button>
        </div>
      </article>
    </div>
    <SupportModal
      v-if="support && s.term?.isCurrent"
      v-bind="support"
      @close="support = undefined"
      @refresh="load"
    />
  </div>
</template>
