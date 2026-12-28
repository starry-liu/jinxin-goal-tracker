<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSession, request, dateTime, toast, warn } from './session'
import { boards, roles, status, type Account, type Membership } from './classes'
import { useRead } from './growth'
import Modal from './Modal.vue'
import Roster from './Roster.vue'
const s = useSession(),
  { termId } = s,
  url = '/admin/terms/' + termId + '/members'
type Member = Membership & Pick<Account, 'displayName' | 'status' | 'title'>
const { data, load } = useRead(async () => ({
  people: await request<Member[]>(url),
  accounts: await request<Account[]>('/admin/accounts'),
}))
const available = computed(() =>
  data.value?.accounts.filter(
    (a) => a.status === 'ACTIVE' && !data.value?.people.some((x) => x.userId === a.id),
  ),
)
const dialog = ref(''),
  person = ref<Member>(),
  chosen = ref<number[]>([]),
  student = ref(true),
  coach = ref(false),
  dirs = ref<string[]>([]),
  history = ref(false)
type Impact = {
  previewVersion: string
  changes: { userId: number; before?: Membership; after: Membership }[]
  impact: Record<'weeks' | 'pairs' | 'support' | 'periods', unknown[]>
}
const preview = ref<Impact>(),
  payload = ref<object>({})
const events = ref<
  { id: number; action: string; detailJson: string; operatorId: number; createdAt: number }[]
>([])
const actions: Record<string, string> = {
  JOIN: '加入',
  REJOIN: '恢复入班',
  EXITED: '退班',
  UPDATE: '变更',
  GRADUATED: '毕业',
  MIGRATE: '迁移',
}
function eventLabel(raw: string) {
  const { after } = JSON.parse(raw)
  return after?.directorModules
    ? roles(after) +
        ' · ' +
        status[after.memberStatus as Membership['memberStatus']] +
        (after.allowExitedHistory ? ' · 本人可查历史' : '')
    : ''
}
async function open(action: string, x?: Member) {
  preview.value = undefined
  person.value = x
  chosen.value = x ? [x.userId] : []
  student.value = x?.isStudent ?? true
  coach.value = !!x?.isCoach
  dirs.value = x ? [...x.directorModules] : []
  history.value = !!x?.allowExitedHistory
  if (action === '变更流水') events.value = await request(url + '/' + x!.userId + '/events')
  dialog.value = action
}
function setCoach() {
  if (coach.value) {
    student.value = false
    dirs.value = []
  }
}
const roleEdit = computed(() => ['选入本班', '修改角色', '恢复入班'].includes(dialog.value))
const name = (id: number) => data.value?.accounts.find((a) => a.id === id)?.displayName
async function save() {
  if (!preview.value) {
    const x = person.value
    const fields = {
      isStudent: student.value,
      isCoach: coach.value,
      directorModules: [...dirs.value],
    }
    payload.value = x
      ? {
          userId: x.userId,
          revision: x.revision,
          ...(roleEdit.value
            ? { ...fields, memberStatus: 'ACTIVE' }
            : {
                ...(dialog.value === '办理退班' ? { memberStatus: 'EXITED' } : {}),
                allowExitedHistory: history.value,
              }),
        }
      : { userIds: [...chosen.value], ...fields }
    preview.value = await request(url + '/preview', 'POST', payload.value)
    return false
  }
  await request(url, 'PUT', { ...payload.value, previewVersion: preview.value.previewVersion })
  toast('班级成员已更新')
  await load()
  if (s.termId === termId) await s.refresh()
}
</script>
<template>
  <section class="growth panel">
    <div class="actions justify-between">
      <h2>成员与角色 · {{ data?.people.length || 0 }} 人</h2>
      <template v-if="!s.term?.isArchived"
        ><Roster @saved="load" /><button class="primary" @click="open('选入本班')">
          从账号库选入本班
        </button></template
      >
    </div>
    <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
      <div class="inset-card" v-for="m in s.modules">
        {{ m.moduleName }}总监 ·
        {{
          data?.people
            .filter(
              (x) =>
                x.status === 'ACTIVE' &&
                x.memberStatus === 'ACTIVE' &&
                x.directorModules.includes(m.moduleCode),
            )
            .map((x) => x.displayName)
            .join('、') || '未指派'
        }}
      </div>
    </div>
    <article class="actions border-t pt-3" v-for="x in data?.people" :key="x.userId">
      <b>{{ x.displayName }} #{{ x.userId }}</b
      ><span>{{ x.title }}</span
      ><span class="badge"
        >{{ roles(x) }} · {{ status[x.memberStatus] }}
        {{ x.status === 'DISABLED' ? '账号停用' : '' }}</span
      >
      <div class="actions ml-auto">
        <button class="btn" @click="open('变更流水', x).catch(warn)">变更流水</button>
        <button class="btn" v-if="x.memberStatus === 'EXITED'" @click="open('历史授权', x)">
          历史授权 · {{ x.allowExitedHistory ? '已开' : '已关' }}
        </button>
        <template v-if="!s.term?.isArchived"
          ><template v-if="x.memberStatus === 'ACTIVE'">
            <button class="btn" @click="open('修改角色', x)">修改角色</button
            ><button class="btn" @click="open('办理退班', x)">办理退班</button></template
          >
          <button
            class="btn"
            v-else
            :disabled="x.status === 'DISABLED'"
            @click="open('恢复入班', x)"
          >
            恢复入班
          </button></template
        >
      </div>
    </article>
    <Modal
      v-if="dialog"
      :title="s.term?.name + ' · ' + dialog"
      :save="dialog === '变更流水' ? undefined : save"
      :disabled="!chosen.length || (roleEdit && !coach && !student && !dirs.length)"
      :ok="preview ? '确认变更' : '预览影响'"
      @close="dialog = ''"
    >
      <div class="growth">
        <p v-if="person">{{ person.displayName }} #{{ person.userId }}</p>
        <template v-if="dialog === '变更流水'"
          ><div class="inset-card" v-for="x in events">
            {{ dateTime(x.createdAt) }} · {{ actions[x.action] || x.action }} ·
            {{ eventLabel(x.detailJson) }} · 操作人 #{{ x.operatorId || '系统' }}
          </div></template
        >
        <template v-else-if="preview"
          ><h2>影响预览</h2>
          <p v-for="x in preview.changes">
            {{ name(x.userId) }} ·
            {{
              x.before ? roles(x.before) + '（' + status[x.before.memberStatus] + '）' : '未加入'
            }}
            → {{ roles(x.after) }}（{{ status[x.after.memberStatus] }}）{{
              x.after.allowExitedHistory ? '本人可查历史' : ''
            }}
          </p>
          <p class="hint">
            涉及未封存周 {{ preview.impact.weeks.length }} · 开放参与区间
            {{ preview.impact.periods.length }} · 配对及邀请 {{ preview.impact.pairs.length }} ·
            在途支持
            {{ preview.impact.support.length }}。失去参训资格会结束参与和配对，原封存成绩保留。
          </p>
          <button type="button" class="btn" @click="preview = undefined">返回修改</button></template
        >
        <template v-else-if="roleEdit"
          ><div v-if="!person" class="max-h-48 overflow-y-auto inset-card">
            <label class="block" v-for="a in available"
              ><input type="checkbox" :value="a.id" v-model="chosen" /> {{ a.displayName }} ·
              {{ a.username }}</label
            >
            <p v-if="!available?.length">请先到人员账号库创建或启用账号。</p>
          </div>
          <label><input type="checkbox" v-model="coach" @change="setCoach" /> 教练</label>
          <label><input type="checkbox" v-model="student" :disabled="coach" /> 考核学员</label>
          <div class="actions">
            <label v-for="(v, k) in boards"
              ><input type="checkbox" :value="k" :disabled="coach" v-model="dirs" />
              {{ v }}总监</label
            >
          </div>
          <p>本班教练不能兼任学员或总监。学员可以同时负责板块。</p></template
        >
        <label v-else><input type="checkbox" v-model="history" /> 允许本人只读查看历史档案</label>
      </div>
    </Modal>
  </section>
</template>
