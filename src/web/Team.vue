<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useSession, request, toast, warn, pct, dateTime } from './session'
import { useRead, results, states } from './growth'
import type {
  TeamDTO,
  PartnerSharedDTO,
  PartnerPairDTO,
  CommunityMember,
  MomentDTO,
} from '../shared/types'
import Journey from './Journey.vue'
import SupportModal from './SupportModal.vue'
import MomentModal from './MomentModal.vue'
import Modal from './Modal.vue'
const s = useSession(),
  { termId } = s,
  uid = s.user!.id,
  path = '/terms/' + termId,
  root = '/partner-pairs'
type Withdrawal = Pick<MomentDTO, 'id' | 'revision'>
const own = computed(() => !s.isReadOnly && s.personal && s.current?.id === termId)
const { data, load, loading } = useRead(async () => {
  if (!termId) return
  const team = await request<TeamDTO>(path + '/team')
  let shared: PartnerSharedDTO | undefined
  let invites: (PartnerPairDTO & { inviterName: string; inviteeName: string })[] = []
  if (own.value) {
    invites = await request(root, 'GET', { termId })
    if (team.partner && team.features.partnersEnabled)
      shared = await request(root + '/shared', 'GET', { termId, userId: team.partner.id })
  }
  return { team, shared, invites }
}, 10000)
const active = computed(() => data.value?.invites.find((x) => x.status === 'ACTIVE'))
const pending = computed(() => data.value?.invites.filter((x) => x.status === 'PENDING') || [])
const invited = ref<CommunityMember[]>([]),
  pick = ref<number>(),
  end = ref<PartnerPairDTO>(),
  support = ref<{ recipient?: number; create?: boolean; record?: number }>(),
  edit = ref<Partial<MomentDTO>>(),
  busy = ref(false)
const canWithdraw = computed(() => data.value?.team.isCurrent && s.user?.isStudent && !s.isReadOnly)
watch(data, (result) => {
  if (!result || s.termId !== termId || s.user?.id !== uid) return
  const flags = result.team.features
  s.features = flags
  if (!flags.momentsEnabled) edit.value = undefined
  if (!flags.partnersEnabled) invited.value = []
  if (!flags.supportEnabled && support.value?.create) support.value = undefined
})
async function candidates() {
  try {
    invited.value = (
      await request<CommunityMember[]>(root + '/candidates', 'GET', { termId })
    ).filter((x) => x.id !== uid)
    if (!invited.value.length) toast('暂无可邀请同学', 'warn')
  } catch (e) {
    warn(e)
  }
}
async function act(action: string, pair?: PartnerPairDTO) {
  busy.value = true
  try {
    if (pair)
      await request(root + '/' + pair.id, 'PATCH', { termId, action, revision: pair.revision })
    else await request(root, 'POST', { termId, inviteeId: pick.value })
    pick.value = undefined
    invited.value = []
    toast(pair ? '配对状态已更新' : '邀请已发出')
    await load()
  } catch (e) {
    warn(e)
    await load()
  } finally {
    busy.value = false
  }
}
async function withdraw(x: Withdrawal) {
  try {
    await request(path + '/moments/' + x.id, 'PATCH', { revision: x.revision, withdraw: true })
    await load()
  } catch (e) {
    warn(e)
  }
}
const moduleName = (code: string) => s.modules.find((x) => x.moduleCode === code)?.moduleName
</script>
<template>
  <div class="growth">
    <template v-if="data">
      <Journey :info="data.team" :name="data.team.termName"
        ><button class="btn" :disabled="loading" @click="load">刷新团队</button></Journey
      >
      <div class="grid lg:grid-cols-2 gap-4 items-start">
        <div class="space-y-4 min-w-0">
          <section class="panel">
            <h2>共同愿景与班级旅程</h2>
            <p v-if="data.team.culture?.sharedVision">{{ data.team.culture.sharedVision }}</p>
            <div
              class="border-l-2 border-amber-400 pl-3"
              v-for="m in data.team.culture?.milestones"
              :key="m.id"
            >
              <b>{{ m.title }}</b> · {{ m.startDate }}
              {{ m.endDate !== m.startDate ? '至 ' + m.endDate : '' }}
              <p>{{ m.description }}</p>
            </div>
            <div class="inset-card">
              <p>
                集体行动完成率 · 已完成 {{ data.team.actions.done }} /
                {{ data.team.actions.total }} 项
              </p>
              <strong class="text-teal-700 text-2xl">{{ pct(data.team.actions.progress) }}</strong>
            </div>
            <RouterLink
              class="btn inline-block"
              :to="{ path: '/reports', query: { termId, moduleCode: s.code } }"
              >团队行动全景报表 →</RouterLink
            >
          </section>
          <section
            v-if="own && (data.team.features.partnersEnabled || active || pending.length)"
            class="panel"
          >
            <h2>{{ s.partnerLabel }}</h2>
            <template v-if="active"
              ><div class="actions" v-if="data.team.partner">
                <span
                  :class="data.team.partner.avatarBg"
                  class="text-white rounded-full grid place-items-center size-9"
                  >{{ data.team.partner.displayName[0] }}</span><b>{{
                  data.team.partner.displayName
                }}</b
                >{{ data.team.partner.title }}
                <button
                  v-if="data.team.features.supportEnabled"
                  class="primary"
                  @click="support = { create: true, recipient: data.team.partner.id }"
                >
                  向{{ s.partnerLabel }}申请支持
                </button>
              </div>
              <p v-else>当前配对不可访问</p>
              <button class="btn" @click="end = active">解除伙伴关系</button>
              <div
                v-if="data.team.features.partnersEnabled && data.shared"
                class="inset-card"
                aria-label="伙伴共享内容"
              >
                <strong>对方主动共享的内容</strong>
                <p v-if="data.shared.growthVision">愿景 · {{ data.shared.growthVision }}</p>
                <p
                  v-for="g in data.shared.goals"
                  :key="g.moduleCode + g.goalLevel + g.periodKey + g.goalId"
                >
                  {{ moduleName(g.moduleCode) }} {{ g.goalLevel }} {{ g.periodKey }} ·
                  {{ g.content }} {{ g.successCriteria }} {{ g.targetValue ?? ''
                  }}{{ g.targetUnit }}
                </p>
                <p
                  v-for="x in data.shared.outcomes"
                  :key="x.moduleCode + x.goalLevel + x.periodKey + x.goalId"
                >
                  {{ moduleName(x.moduleCode) }} {{ x.goalLevel }} {{ x.periodKey }} ·
                  {{ results[x.outcomeStatus] }} {{ x.actualOutcome }} {{ x.actualValue ?? ''
                  }}{{ x.actualUnit }}
                </p>
                <button
                  v-for="r in data.shared.requests"
                  class="block btn"
                  :key="r.id"
                  @click="support = { record: r.id }"
                >
                  {{ states[r.status] }} · {{ r.needText }}
                </button>
              </div></template
            >
            <template v-else>
              <p class="text-xs">双方同意后生效。只共享主动开启的内容，解除不扣分。</p>
              <div v-for="x in pending" :key="x.id" class="inset-card">
                <b>{{ x.inviterId === uid ? x.inviteeName : x.inviterName }}</b> ·
                {{ x.coordinatorId ? '管理员协调邀请，需双方确认' : '伙伴邀请' }}
                <div class="actions">
                  <button
                    class="btn"
                    v-if="x.inviterId === uid && !x.coordinatorId"
                    :disabled="busy"
                    @click="act('WITHDRAW', x)"
                  >
                    撤回邀请
                  </button>
                  <template v-else
                    ><span v-if="x.inviterId === uid ? x.inviterAcceptedAt : x.inviteeAcceptedAt"
                      >等待对方确认</span
                    ><button
                      v-else-if="data.team.features.partnersEnabled"
                      class="primary"
                      :disabled="busy"
                      @click="act('ACCEPT', x)"
                    >
                      同意配对
                    </button>
                    <button class="btn" :disabled="busy" @click="act('DECLINE', x)">
                      拒绝邀请
                    </button></template
                  >
                </div>
              </div>
              <button class="btn" v-if="data.team.features.partnersEnabled" @click="candidates">
                浏览可邀请同学
              </button>
              <div v-if="invited.length && data.team.features.partnersEnabled" class="actions">
                <select class="field" aria-label="邀请同学" v-model="pick">
                  <option v-for="u in invited" :key="u.id" :value="u.id">
                    {{ u.displayName }} #{{ u.id }}
                  </option></select
                ><button class="primary" :disabled="!pick || busy" @click="act('INVITE')">
                  发出邀请
                </button>
              </div></template
            >
          </section>
          <div class="panel actions" v-if="s.term?.isCurrent">
            <button
              class="btn"
              v-if="own && data.team.features.supportEnabled"
              @click="support = { create: true }"
            >
              申请支持</button
            ><button class="btn" @click="support = {}">支持请求收发</button>
          </div>
        </div>
        <section class="panel">
          <div class="actions justify-between">
            <h2>团队成长瞬间 · 我的贡献</h2>
            <button
              v-if="own && data.team.features.momentsEnabled"
              class="primary"
              @click="edit = {}"
            >
              发布成长瞬间
            </button>
          </div>
          <p v-if="!data.team.features.momentsEnabled">
            本班已关闭公开分享。<template v-if="canWithdraw"
              ><button
                v-for="h in data.team.myMoments"
                :key="h.id"
                class="btn break-all whitespace-normal"
                @click="withdraw(h)"
              >
                撤下我的分享 · {{ h.outcomeSummary }}
              </button></template
            >
          </p>
          <p v-else-if="!data.team.moments.length">暂无公开分享</p>
          <article
            class="inset-card"
            v-for="m in data.team.features.momentsEnabled ? data.team.moments : []"
            :key="m.id"
          >
            <b>{{ m.displayName }}</b>
            <span class="badge">{{ m.kind === 'MOMENT' ? '成长瞬间' : '我的贡献' }}</span>
            <small>{{ dateTime(m.createdAt) }}</small>
            <p>{{ m.outcomeSummary }}</p>
            <p v-if="m.helpToOthers">实际帮助 · {{ m.helpToOthers }}</p>
            <p v-if="m.moduleCode">{{ moduleName(m.moduleCode) }} {{ m.goal?.content }}</p>
            <div v-if="canWithdraw && m.userId === uid" class="actions">
              <button class="btn" v-if="own && data.team.features.momentsEnabled" @click="edit = m">
                编辑分享</button
              ><button class="btn" @click="withdraw(m)">撤下分享</button>
            </div>
          </article>
        </section>
      </div>
    </template>
    <section v-else class="panel">
      {{ loading ? '正在读取班级…' : '暂无可访问的班级' }}
      <button v-if="termId" class="btn" @click="load">重新读取</button>
    </section>
    <MomentModal v-if="edit" :initial="edit" @close="edit = undefined" @saved="load" />
    <SupportModal
      v-if="support && s.current"
      v-bind="support"
      @refresh="load"
      @close="support = undefined"
    />
    <Modal
      v-if="end"
      title="解除伙伴关系"
      ok="确认解除"
      :save="() => act('END', end)"
      @close="end = undefined"
      >解除后双方立即停止访问共享内容，不扣分。已查看的内容无法保证外部撤回。</Modal
    >
  </div>
</template>
