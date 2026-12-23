<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useSession, request, dateTime, toast, warn } from './session'
import type { LockRequest, LockPreviewDTO, GrantLogDTO, MemberDTO, Level, Week } from '../shared/types'
import Modal from './Modal.vue'
const p = defineProps<{ week: Week; users: MemberDTO[]; readOnly?: boolean; invalid?: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()
const s = useSession(),
  path = '/locks/' + s.code
const week = { ...p.week },
  users = p.users.map((u) => ({ ...u })),
  moduleCode = s.code
let pinned: LockRequest
const scope = ref<'USER' | 'ALL'>('USER'),
  target = ref(users[0]?.id),
  layers = ref('L3,L4'),
  action = ref<LockRequest['action']>('LOCKED'),
  hours = ref<12 | 24 | null>(12),
  reason = ref('')
const logs = ref<(GrantLogDTO & { periodKey: string })[]>([]),
  history = ref(!!p.readOnly),
  preview = ref<LockPreviewDTO>(),
  busy = ref(false)
const labels: Record<string, string> = {
  LOCKED: '手动锁定',
  UNLOCKED: '开放学员修改',
  DEFAULT: '恢复默认',
  ADMIN: '授权补交',
  REACTIVATION: '恢复补交',
}
let seq = 0
watch(
  [target, history],
  async () => {
    const i = ++seq
    logs.value = []
    if (!history.value || !target.value) return
    try {
      const data = await request<typeof logs.value>(path, 'GET', {
        termId: week.termId,
        targetUserId: target.value,
      })
      if (i === seq) logs.value = data
    } catch (e) {
      warn(e)
    }
  },
  { immediate: true },
)
const body = computed<LockRequest>(() => ({
  termId: week.termId,
  weekStart: week.weekStart,
  yearMonth: week.yearMonth,
  targetScope: scope.value,
  ...(scope.value === 'USER' ? { targetUserId: target.value } : {}),
  levels: layers.value.split(',') as Level[],
  action: action.value,
  durationHours: action.value === 'UNLOCKED' ? hours.value : undefined,
  reason: reason.value.trim(),
}))
async function save() {
  if (history.value) return
  busy.value = true
  try {
    if (!preview.value) {
      pinned = body.value
      preview.value = await request(path + '/preview', 'POST', pinned)
      return false
    }
    await request(path, 'POST', { ...pinned, previewVersion: preview.value.previewVersion })
    toast(
      '已更新锁控' +
        (preview.value.exceptions.length
          ? '，保留 ' + preview.value.exceptions.length + ' 人的个人例外'
          : ''),
    )
    emit('saved')
  } catch (e) {
    preview.value = undefined
    throw e
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    :invalid="
      !history &&
      (invalid ||
        !s.director ||
        moduleCode !== s.code ||
        p.week.termId !== week.termId ||
        p.week.weekStart !== week.weekStart ||
        (scope === 'USER' && !p.users.some((u) => u.id === target)))
    "
    :title="history ? '授权记录' : '手动锁定 / 开放学员修改'"
    :ok="history ? '关闭' : preview ? '确认执行' : '试算影响'"
    :save="save"
    :disabled="!history && !reason.trim()"
    @close="emit('close')"
  >
    <p class="hint">
      {{ s.term?.name }} · {{ s.mod?.moduleName }} · {{ week.weekLabel }}（{{ week.weekStart }}）
    </p>
    <fieldset :disabled="busy || !!preview" class="space-y-2">
      <button v-if="!readOnly" type="button" class="btn" @click="history = !history">
        {{ history ? '返回锁控' : '查看授权记录' }}
      </button>
      <label v-if="!history" class="block"
        >操作范围<select v-model="scope" class="field">
          <option value="USER">当前学员</option>
          <option value="ALL">本板块全员</option>
        </select></label
      >
      <label v-if="history || scope === 'USER'" class="block"
        >目标学员<select v-model="target" class="field">
          <option v-for="u in users" :key="u.id" :value="u.id">{{ u.displayName }}</option>
        </select></label
      >
      <template v-if="!history"
        ><label class="block"
          >目标层级<select class="field" v-model="layers">
            <option value="L1">L1 学期总目标</option>
            <option value="L2">L2 {{ week.yearMonth }} 月目标</option>
            <option value="L3">L3 周目标</option>
            <option value="L4">L4 每日行动</option>
            <option value="L3,L4">L3 + L4 周目标与行动</option>
          </select></label
        >
        <label class="block"
          >执行动作<select class="field" v-model="action">
            <option v-for="k in ['LOCKED', 'UNLOCKED', 'DEFAULT']" :value="k" :key="k">
              {{ labels[k] }}
            </option>
          </select></label
        >
        <label v-if="action === 'UNLOCKED'" class="block"
          >开放期限<select v-model="hours" class="field">
            <option :value="12">12 小时</option>
            <option :value="24">24 小时</option>
            <option :value="null">持续开放至对应范围封存</option></select
          >开放修改不延长个人提交截止。</label
        >
        <label class="block">操作原因<input class="field" required v-model="reason" /></label
      ></template>
    </fieldset>
    <template v-if="history"
      ><p v-if="!logs.length">暂无授权记录</p>
      <p v-for="(x, i) in logs" :key="i" class="text-xs border-t pt-2">
        {{ dateTime(x.createdAt) }} · {{ x.scope === 'ALL' ? '全员' : '个人' }} ·
        {{ x.periodKey || '学期' }} {{ x.level }} {{ labels[x.action] || x.action }} · 操作者 #{{
          x.operatorId
        }}<br />{{ x.reason }} {{ x.expiresAt ? ' · 至 ' + dateTime(x.expiresAt) : '' }}
      </p></template
    >
    <div v-if="preview" class="hint space-y-1">
      <strong>试算 {{ preview.people.length }} 人 · 个人例外 {{ preview.exceptions.length }} 人</strong>
      <p v-if="action === 'UNLOCKED'">
        {{ preview.expiresAt ? '开放至 ' + dateTime(preview.expiresAt) : '持续至对应范围封存' }}
      </p>
      <p v-for="x in preview.people" :key="x.id">
        {{ x.displayName }} ·
        {{ x.exceptions.length ? '保留个人例外 ' + x.exceptions.join('、') : '适用' }} ·
        {{ x.missing.length ? '缺项 ' + x.missing.join('、') : '内容完整'
        }}<b
          class="text-rose-700"
          v-if="
            action === 'LOCKED' &&
            x.missing.some((l) => preview?.levels.includes(l) && !x.exceptions.includes(l))
          "
        >
          · 锁后阻断提交</b
        >
      </p>
      <button type="button" class="btn" @click="preview = undefined">返回修改</button>
    </div>
  </Modal>
</template>
