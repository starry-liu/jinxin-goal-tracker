<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { request, useSession, toast, warn, yearMonth, range, problem, type Term } from './session'
import Modal from './Modal.vue'
import { boards, type Account } from './classes'
const emit = defineEmits<{ culture: []; select: [id: number] }>()
const templateId = ref(0),
  accounts = ref<Account[]>([]),
  issues = ref<{ termId: number; userId: number; issueCode: string; detail: string }[]>([])
function counts(id: number) {
  const list = accounts.value.flatMap((x) =>
    x.memberships.filter((m) => m.termId === id && m.memberStatus === 'ACTIVE'),
  )
  return (
    '学员 ' +
    list.filter((x) => x.isStudent).length +
    ' · 教练 ' +
    list.filter((x) => x.isCoach).length +
    ' · 总监 ' +
    list.filter((x) => x.directorModules.length).length
  )
}
const person = (x: { displayName: string }) => x.displayName
const s = useSession(),
  terms = ref<Term[]>([]),
  settings = ref({ systemTitle: '', appBaseUrl: '' })
const draft = ref({ id: 0, name: '', startDate: '', endDate: '', hasData: false }),
  preview = ref<
    Term & {
      previewVersion: string
      readiness: {
        students: { displayName: string }[]
        studentCount: number
        graduatingCount: number
        graduatingStudents: { displayName: string }[]
        firstWeekExemptCount: number
        hasManifesto: boolean
        warnings: string[]
        oldUnsealedWeeks: unknown[]
        enabledModules: {
          moduleCode: string
          directorIds: number[]
          firstWeekDates: string[]
          studentWebhookConfigured: boolean
          directorWebhookConfigured: boolean
          firstWeekExemptCount: number
        }[]
      }
      affectedTasks?: {
        id: number
        moduleCode: string
        userId: number
        taskDate: string
        weekStartDate: string
        isCompleted: boolean
      }[]
      affected: { weekStartDate: string; moduleCode: string }[]
      warning?: string
    }
  >()
const action = ref(''),
  error = ref('')
const url = '/admin/terms'
async function load() {
  try {
    accounts.value = await request('/admin/accounts')
    issues.value = await request('/admin/migration-issues')
    terms.value = await request(url)
    settings.value = await request('/admin/settings')
  } catch (e) {
    warn(e)
  }
}
void load()
async function system() {
  try {
    await request('/admin/settings', 'PUT', settings.value)
    await s.refresh()
    toast('系统设定已保存')
  } catch (e) {
    warn(e)
  }
}
function edit(a: string, t?: Term) {
  templateId.value = 0
  draft.value = t
    ? { id: t.id, name: t.name, startDate: t.startDate, endDate: t.endDate, hasData: t.hasData }
    : { id: 0, name: '', startDate: s.today, endDate: s.today, hasData: false }
  action.value = a
}
function payload() {
  const { id, name, startDate, endDate } = draft.value
  return {
    id: id || undefined,
    templateTermId: (!id && templateId.value) || undefined,
    name: name.trim() || '排期预览',
    startDate,
    endDate,
    ...(action.value === '确认排期'
      ? { isConfirmed: true }
      : action.value === '切换当前学期'
        ? { isCurrent: true }
        : action.value === '归档学期'
          ? { isArchived: true }
          : {}),
  }
}
let version = 0
watch(
  [draft, action, templateId],
  async () => {
    const v = ++version
    preview.value = undefined
    error.value = ''
    if (!action.value) return
    try {
      const data = await request<NonNullable<typeof preview.value>>(
        url,
        draft.value.id ? 'PUT' : 'POST',
        { ...payload(), previewOnly: true },
      )
      if (v === version) preview.value = data
    } catch (e) {
      if (v === version) error.value = problem(e)
    }
  },
  { deep: true, flush: 'sync' },
)
onUnmounted(() => version++)
async function save() {
  if (!draft.value.name.trim()) throw Error('请输入学期名称')
  if (!preview.value) throw Error('请先完成排期预览')
  const saved = await request<Term>(url, draft.value.id ? 'PUT' : 'POST', {
    ...payload(),
    previewVersion: preview.value.previewVersion,
  })
  await s.refresh(saved.id)
  emit('select', saved.id)
  await load()
  toast('学期设定已保存')
}
</script>
<template>
  <div class="space-y-4">
    <details v-if="issues.length" class="p-3 bg-amber-50 text-amber-950 text-sm rounded-xl">
      <summary>历史迁移待核实提示 · {{ issues.length }} 条</summary>
      <p v-for="x in issues">
        班 #{{ x.termId }} · 账号 #{{ x.userId || '—' }} · {{ x.issueCode }} {{ x.detail }}
      </p>
    </details>
    <section class="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-bold text-slate-900">学期时间周期设定与起止日对齐</h2>
          <button class="btn" @click="$emit('culture')">团队文化与成长设置 →</button>
          <p class="text-xs text-slate-500">
            起日自动对齐所在周一，结束日自动对齐所在周日；已有计划/打卡数据的学期锁定起止日期（仅可改名称）。
          </p>
        </div>
        <button
          class="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm"
          @click="edit('新建学期时间周期')"
        >
          + 新建班级
        </button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-xs min-w-[950px]">
          <thead>
            <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
              <th class="py-2.5 px-3 font-semibold">学期名称</th>
              <th class="py-2.5 px-3 font-semibold">对齐后周一 ~ 周日</th>
              <th class="py-2.5 px-3 font-semibold text-center">总周数</th>
              <th class="py-2.5 px-3 font-semibold">按周一生成归属月份</th>
              <th class="py-2.5 px-3 font-semibold">状态</th>
              <th class="py-2.5 px-3 font-semibold text-right">周期设定操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200">
            <tr
              v-for="t in terms"
              :key="t.id"
              :class="t.isCurrent ? 'bg-emerald-50/30' : 'hover:bg-slate-50'"
            >
              <td class="py-3 px-3 font-bold text-slate-900">
                <button class="text-indigo-700" @click="emit('select', t.id)">{{ t.name }}</button>
                <p class="font-normal">{{ counts(t.id) }}</p>
              </td>
              <td class="py-3 px-3 tabular-nums font-mono text-slate-700">
                {{ t.startDate }} ~ {{ t.endDate }}
              </td>
              <td class="py-3 px-3 text-center font-bold tabular-nums">{{ t.weekCount }}周</td>
              <td class="py-3 px-3 text-slate-600">{{ t.months.join('、') }}</td>
              <td class="py-3 px-3">
                <span
                  v-if="t.isCurrent"
                  class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[11px]"
                  >当前执行中</span
                ><span
                  v-else-if="t.isArchived"
                  class="px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 font-semibold text-[11px]"
                  >已归档只读</span
                ><span
                  v-else-if="t.isConfirmed"
                  class="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-semibold text-[11px]"
                  >{{ t.activatedAt ? '已切走' : '已确认待开班' }}</span
                ><span
                  v-else
                  class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold text-[11px]"
                  >候选草稿 (可改日期)</span
                >
              </td>
              <td class="py-3 px-3 text-right space-x-1.5 whitespace-nowrap">
                <span v-if="t.isArchived" class="text-slate-400">归档锁定</span
                ><template v-else>
                  <button
                    class="px-2.5 py-1 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-semibold"
                    @click="edit('编辑学期周期', t)"
                  >
                    {{ t.hasData ? '✎ 修改名称 (日期已锁)' : '✎ 修改周期与对齐预览' }}
                  </button>
                  <button
                    v-if="!t.isConfirmed"
                    class="px-2.5 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 font-semibold"
                    @click="edit('确认排期', t)"
                  >
                    ✓ 确认排期
                  </button>
                  <button
                    v-else-if="!t.isCurrent"
                    class="px-2.5 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 font-semibold"
                    @click="edit('切换当前学期', t)"
                  >
                    设为当前班级
                  </button>
                  <button v-if="t.isConfirmed" class="btn" @click="edit('归档学期', t)">
                    归档学期
                  </button></template
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section
      class="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4"
      v-if="s.current"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-bold text-slate-900">当前学期周序列与周一月份归属明细</h2>
          <p class="text-xs text-slate-500">跨月周按周一归属月份 · {{ s.current.name }}</p>
        </div>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        <div
          v-for="ym in s.current.months"
          :key="ym"
          class="p-3.5 rounded-xl border space-y-2"
          :class="
            ym > s.today.slice(0, 7)
              ? 'border-dashed border-indigo-300 bg-indigo-50/20'
              : 'border-slate-200 bg-slate-50/60'
          "
        >
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-slate-900">{{ yearMonth(ym) }}</span><span
              class="text-[11px] text-indigo-700 font-semibold"
              >{{ s.current.weeks.filter((w) => w.yearMonth === ym).length }}周</span
            >
          </div>
          <div class="space-y-1">
            <div
              v-for="w in s.current.weeks.filter((w) => w.yearMonth === ym)"
              :key="w.weekStart"
              class="text-xs flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200/80 tabular-nums"
            >
              <span class="font-semibold">{{ w.weekLabel }} · {{ range(w.weekStart) }}</span
              ><span class="text-[10px] text-slate-500">{{
                w.isCurrent ? '本周' : w.isFuture ? '待开启' : '已结束'
              }}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
    <form class="panel flex flex-wrap items-end gap-4" @submit.prevent="system">
      <label class="flex-1 min-w-48"
        >系统名称<input
          class="field"
          v-model.trim="settings.systemTitle"
          required
          maxlength="100" /></label
      ><label class="flex-1 min-w-48"
        >访问地址 (app_base_url)<input
          v-model.trim="settings.appBaseUrl"
          type="url"
          class="field"
          placeholder="https://example.com" /></label
      ><button class="primary">保存系统设置</button>
    </form>
    <Modal
      v-if="action"
      :title="action + ' · 对齐试算预览'"
      :disabled="!preview"
      :ok="
        action === '新建学期时间周期'
          ? '保存候选学期排期'
          : action === '编辑学期周期'
            ? '保存学期设定'
            : action === '确认排期'
              ? action
              : '确认' + action
      "
      :save="save"
      @close="action = ''"
    >
      <label v-if="!draft.id"
        >配置模板<select class="field" v-model="templateId">
          <option :value="0">空白新建</option>
          <option v-for="t in terms" :value="t.id">{{ t.name }}</option></select
        ><small
          >复制板块、时间规则、提示、功能开关、主题和伙伴称谓。不复制成员、总监、机器人地址、专属宣言、里程碑或成绩。</small
        ></label
      >
      <template v-if="action.startsWith('新建') || action.startsWith('编辑')"
        ><p class="hint">
          {{
            draft.hasData
              ? '已有业务数据，起止日期已锁定。'
              : '起日对齐周一，结束日对齐周日，按周一生成归属月份。'
          }}
        </p>
        <label class="block"
          >学期名称<input v-model="draft.name" required class="field" maxlength="100"
        /></label>
        <div class="grid grid-cols-2 gap-2">
          <label
            >候选开始日期<input
              class="field"
              type="date"
              v-model="draft.startDate"
              :disabled="draft.hasData"
              required /></label
          ><label
            >候选结束日期<input
              type="date"
              class="field"
              v-model="draft.endDate"
              :disabled="draft.hasData"
              required
          /></label></div
      ></template>
      <p v-else>
        {{ draft.name }} ·
        {{
          action === '归档学期'
            ? '归档后将永久只读，尚有执行周时不能归档。'
            : action === '确认排期'
              ? '确认后可设为当前班级。'
              : '切换后原学期停止写入。'
        }}
      </p>
      <div v-if="preview" class="hint">
        对齐后起日：{{ preview.startDate }} (周一) · 止日：{{ preview.endDate }} (周日)<br />合计
        {{ preview.weekCount }} 周 · {{ preview.months.join('、') }}
        <div v-if="preview.affectedTasks?.length" class="text-amber-800">
          切走期间已过日截止的行动 {{ preview.affectedTasks.length }} 项，请核对免做范围。
          <p v-for="t in preview.affectedTasks" :key="t.id">
            {{ s.modules.find((m) => m.moduleCode === t.moduleCode)?.moduleName }} · 学员 #{{
              t.userId
            }}
            · {{ t.taskDate }} 行动 #{{ t.id }} {{ t.isCompleted ? '已完成' : '未完成' }}
          </p>
        </div>
        <div v-if="action === '归档学期'">
          自动结业 {{ preview.readiness.graduatingCount }} 人 ·
          {{ preview.readiness.graduatingStudents.map(person).join('、') }}
        </div>
        <div v-if="action === '切换当前学期'" class="space-y-2">
          <h3 class="font-bold">开班准备度</h3>
          <p>
            考核学员 {{ preview.readiness.studentCount }} 人 ·
            {{ preview.readiness.students.map(person).join('、') }} · 首周免考
            {{ preview.readiness.firstWeekExemptCount }} 人
          </p>
          <p>
            宣言{{ preview.readiness.hasManifesto ? '已配置' : '未配置' }} · 旧班待补封
            {{ preview.readiness.oldUnsealedWeeks.length }} 周
          </p>
          <p v-for="m in preview.readiness.enabledModules">
            {{ boards[m.moduleCode] }} · 总监
            {{
              m.directorIds
                .map((id) => accounts.find((x) => x.id === id)?.displayName)
                .join('、') || '未指派'
            }}
            · 首周 {{ m.firstWeekDates.join('、') }} · 免考 {{ m.firstWeekExemptCount }} 人 ·
            学员群{{ m.studentWebhookConfigured ? '就绪' : '未配置' }} / 督导群{{
              m.directorWebhookConfigured ? '就绪' : '未配置'
            }}
          </p>
          <p v-for="warning in preview.readiness.warnings" class="text-amber-900">{{ warning }}</p>
        </div>
        <p v-if="preview.warning">{{ preview.warning }}</p>
        <p v-for="w in preview.affected" :key="w.moduleCode + w.weekStartDate">
          {{ s.modules.find((m) => m.moduleCode === w.moduleCode)?.moduleName }}
          {{ w.weekStartDate }}
        </p>
      </div>
      <p v-else>{{ error || '试算中…' }}</p>
    </Modal>
  </div>
</template>
