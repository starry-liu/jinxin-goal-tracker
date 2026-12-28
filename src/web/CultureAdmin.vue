<script setup lang="ts">
import { ref, watch } from 'vue'
import { request, useSession, warn, toast, type Term } from './session'
import { pairs } from './growth'
import type {
  CultureContext,
  BrandDTO,
  CultureDTO,
  ModulePromptDTO,
  CommunityMember,
  PartnerPairDTO,
} from '../shared/types'
const s = useSession(),
  terms = ref<Term[]>([]),
  termId = ref(s.termId),
  code = ref(s.code || 'career'),
  brand = ref<BrandDTO>(),
  culture = ref<CultureDTO>(),
  prompt = ref<ModulePromptDTO>()
const candidates = ref<CommunityMember[]>([]),
  records = ref<(PartnerPairDTO & { inviterName: string; inviteeName: string })[]>([]),
  a = ref<number>(),
  b = ref<number>(),
  busy = ref(false)
const flags = ref({ ...s.features! })
const switches = {
  partnersEnabled: '成长伙伴',
  supportEnabled: '请求支持',
  momentsEnabled: '成长瞬间与贡献',
  reflectionsEnabled: '每周复盘与反馈',
  journeyEnabled: '个人成长历程',
}
const labels = {
  termCode: '班级编号',
  teamNickname: '团队昵称',
  teamManifesto: '团队宣言',
  sharedVision: '共同愿景',
  partnerLabel: '伙伴展示别名',
}
async function roster() {
  if (!s.features?.partnersEnabled || !s.current || s.current.id !== termId.value) return
  const params = { termId: s.current.id }
  ;[candidates.value, records.value] = await Promise.all([
    request<CommunityMember[]>('/partner-pairs/candidates', 'GET', params),
    request<typeof records.value>('/admin/partner-pairs', 'GET', params),
  ])
}
async function init() {
  brand.value = await request('/admin/brand')
  terms.value = await request('/admin/terms')
  termId.value ??= terms.value[0]?.id
  await roster()
}
init().catch(warn)
watch(
  termId,
  async (t) => {
    culture.value = undefined
    if (!t) return
    try {
      const d = await request<CultureContext>('/terms/' + t + '/culture')
      if (t === termId.value) culture.value = d.culture ?? undefined
    } catch (e) {
      warn(e)
    }
  },
  { immediate: true },
)
watch(
  code,
  async (m) => {
    prompt.value = undefined
    try {
      const d = await request<ModulePromptDTO>(
        '/admin/terms/' + termId.value + '/modules/' + m + '/prompts',
      )
      if (m === code.value) prompt.value = d
    } catch (e) {
      warn(e)
    }
  },
  { immediate: true },
)
async function save(area: string) {
  busy.value = true
  try {
    if (area === 'brand') {
      brand.value = await request('/admin/brand', 'PUT', brand.value)
      await s.refresh()
    }
    if (area === 'features') {
      flags.value = await request('/admin/terms/' + termId.value + '/features', 'PUT', flags.value)
      await s.refresh()
      await roster()
    }
    if (area === 'culture') {
      const { termId: t, milestones, ...fields } = culture.value!
      const d = await request<CultureContext>('/admin/terms/' + t + '/culture', 'PUT', {
        ...fields,
        milestones: milestones.map((m, i) => ({
          ...m,
          id: m.id || undefined,
          endDate: m.endDate || m.startDate,
          sortOrder: i + 1,
        })),
      })
      culture.value = d.culture!
      await s.refresh()
    }
    if (area === 'prompt') {
      const { moduleCode, ...fields } = prompt.value!
      prompt.value = await request(
        '/admin/terms/' + termId.value + '/modules/' + moduleCode + '/prompts',
        'PUT',
        fields,
      )
    }
    if (area === 'pairs') {
      await request('/admin/partner-pairs', 'POST', {
        termId: s.current?.id,
        inviterId: a.value,
        inviteeId: b.value,
      })
      a.value = b.value = undefined
      await roster()
    }
    toast(area === 'pairs' ? '已发出协调邀请，等待双方确认' : '已保存设置')
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
function move(i: number, delta: number) {
  const list = culture.value!.milestones
  list.splice(i + delta, 0, ...list.splice(i, 1))
}
</script>
<template>
  <fieldset class="growth grid md:grid-cols-2 gap-4 items-start min-w-0" :disabled="busy">
    <div class="space-y-4 min-w-0">
      <form class="panel" @submit.prevent="save('features')">
        <h2>班级主题与成长开关</h2>
        <label
          >主题色<select class="field" v-model="flags.themeKey">
            <option value="INDIGO">靛蓝</option>
            <option value="TEAL">青绿</option>
            <option value="AMBER">暖琥珀</option>
          </select></label
        >
        <label v-for="(label, key) in switches" class="block"
          ><input type="checkbox" v-model="flags[key]" /> {{ label }}</label
        >
        <p class="hint">
          关闭后禁止新增并隐藏相关公开内容。保留已有记录、撤回与在途收尾，不影响考核成绩。
        </p>
        <button class="primary">保存班级开关</button>
      </form>
      <form class="panel" v-if="brand" @submit.prevent="save('brand')">
        <h2>全局品牌</h2>
        <label class="block"
          >品牌标题<input class="field" required maxlength="150" v-model="brand.title"
        /></label>
        <label class="block"
          >英文副标题<input class="field" maxlength="500" v-model="brand.subtitle"
        /></label>
        <label class="block"
          >平台理念标语<textarea class="field" maxlength="500" v-model="brand.slogan" />
        </label>
        <button class="primary">保存品牌</button>
      </form>
      <form class="panel" @submit.prevent="save('prompt')">
        <h2>板块目标与成果提示</h2>
        <select aria-label="提示板块" class="field" v-model="code">
          <option v-for="m in s.modules" :key="m.moduleCode" :value="m.moduleCode">
            {{ m.moduleName }}
          </option>
        </select>
        <template v-if="prompt"
          ><label class="block"
            ><input type="checkbox" v-model="prompt.promptsEnabled" />
            开启提示（不影响板块启用和必填项）</label
          >
          <label
            v-for="(v, k) in {
              goalPrompt: '目标提示',
              criteriaPrompt: '达成标准提示',
              example: '示例',
            }"
            :key="k"
            class="block"
            >{{ v }}<textarea class="field" maxlength="5000" v-model="prompt[k]" /></label
          ><button class="primary">保存提示模板</button></template
        >
      </form>
      <form v-if="s.term?.isCurrent" class="panel" @submit.prevent="save('pairs')">
        <h2>伙伴协调 · {{ s.current?.name || '暂无活跃学期' }}</h2>
        <template v-if="s.term?.isCurrent && s.features?.partnersEnabled"
          ><p class="hint">仅发出邀请，双方学员各自同意后才配对。</p>
          <select class="field" v-model="a" aria-label="第一位学员" required>
            <option :value="undefined">第一位学员</option>
            <option v-for="u in candidates" :key="u.id" :value="u.id">
              {{ u.displayName }} #{{ u.id }}
            </option>
          </select>
          <select class="field" v-model="b" aria-label="第二位学员" required>
            <option :value="undefined">第二位学员</option>
            <option v-for="u in candidates" :key="u.id" :disabled="a === u.id" :value="u.id">
              {{ u.displayName }} #{{ u.id }}
            </option>
          </select>
          <button class="primary" :disabled="!a || !b || a === b">发出协调邀请</button>
          <button type="button" class="btn ml-2" @click="roster().catch(warn)">刷新名单</button>
          <p class="inset-card" v-for="r in records" :key="r.id">
            {{ r.inviterName }} × {{ r.inviteeName }} · {{ pairs[r.status] }}
            {{
              r.status === 'PENDING'
                ? '已确认 ' + (Number(!!r.inviterAcceptedAt) + Number(!!r.inviteeAcceptedAt)) + '/2'
                : ''
            }}
          </p></template
        >
      </form>
    </div>
    <form class="panel" @submit.prevent="save('culture')">
      <h2>班级文化与旅程</h2>
      <template v-if="culture"
        ><label v-for="(v, k) in labels" :key="k" class="block"
          >{{ v
          }}<textarea
            v-if="k === 'teamManifesto' || k === 'sharedVision'"
            class="field"
            maxlength="5000"
            v-model="culture[k]" /><input v-else class="field" maxlength="100" v-model="culture[k]"
        /></label>
        <h2>阶段里程碑</h2>
        <p class="text-xs">按列表顺序展示，不改变学期排期和成绩。</p>
        <div v-for="(m, i) in culture.milestones" :key="m.id || -i" class="inset-card">
          <label
            >里程碑标题<input class="field" maxlength="200" v-model="m.title" required
          /></label>
          <div class="grid sm:grid-cols-2 gap-2">
            <label>开始日期<input class="field" type="date" v-model="m.startDate" required /></label
            ><label
              >结束日期（可选）<input
                type="date"
                class="field"
                :min="m.startDate"
                v-model="m.endDate"
            /></label>
          </div>
          <label class="block"
            >说明<textarea class="field" v-model="m.description" maxlength="5000" />
          </label>
          <div class="actions">
            <button type="button" class="btn" :disabled="!i" @click="move(i, -1)">上移</button
            ><button
              type="button"
              class="btn"
              :disabled="i === culture.milestones.length - 1"
              @click="move(i, 1)"
            >
              下移</button
            ><button type="button" class="btn" @click="culture.milestones.splice(i, 1)">
              删除里程碑
            </button>
          </div>
        </div>
        <div class="actions">
          <button
            type="button"
            class="btn"
            :disabled="culture.milestones.length >= 20"
            @click="
              culture.milestones.push({
                id: 0,
                termId: culture.termId,
                title: '',
                startDate: '',
                endDate: '',
                description: '',
                sortOrder: 0,
              })
            "
          >
            新增里程碑</button
          ><button class="primary">保存班级文化</button>
        </div></template
      >
    </form>
  </fieldset>
</template>
