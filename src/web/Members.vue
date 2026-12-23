<script setup lang="ts">
import { ref, watch } from 'vue'
import { request, dateTime, toast, warn, useSession, type Mod } from './session'
import type { Actor, LightDTO } from '../shared/types'
import Modal from './Modal.vue'
import Unlock from './Unlock.vue'
import Roster from './Roster.vue'
import Light from './Light.vue'
type User = Actor & {
  username: string
  mobile: string
  status: string
  trafficLight?: LightDTO
  canUnlock?: boolean
}
const s = useSession(),
  users = ref<User[]>([]),
  dialog = ref(''),
  password = ref(''),
  mod = ref<Mod>(),
  selected = ref<number[]>([])
const colors = [
  'bg-indigo-600',
  'bg-emerald-600',
  'bg-amber-500',
  'bg-rose-500',
  'bg-sky-600',
  'bg-violet-600',
  'bg-slate-600',
  'bg-orange-500',
]
function blank(): User {
  return {
    id: 0,
    username: '',
    displayName: '',
    mobile: '',
    title: '',
    avatarBg: colors[0],
    status: 'ACTIVE',
    isAdmin: false,
    isStudent: true,
    directorModules: [],
  }
}
const u = ref(blank()),
  role = ref<{ removedRoles: string[]; roleVersion: string }>(),
  join = ref('')
function roleName(r: string) {
  return r === 'STUDENT'
    ? '考核学员'
    : r === 'ADMIN'
      ? '管理员'
      : s.modules.find((m) => m.moduleCode === r)?.moduleName + '总监'
}
async function load() {
  try {
    users.value = await request('/admin/users', 'GET', { moduleCode: s.code })
  } catch (e) {
    warn(e)
  }
}
void load()
watch(() => s.syncKey, load)
function open(action: string, v?: User) {
  u.value = v ? { ...v, directorModules: [...v.directorModules] } : blank()
  role.value = undefined
  dialog.value = action
  password.value = ''
}
function directors(m: Mod) {
  return users.value.filter((x) => x.status === 'ACTIVE' && x.directorModules.includes(m.moduleCode))
}
function clearOtherRoles() {
  if (!u.value.isCoach) return
  u.value.isStudent = false
  u.value.isAdmin = false
  u.value.directorModules = []
}
function assign(m: Mod) {
  mod.value = m
  selected.value = directors(m).map((x) => x.id)
  dialog.value = 'directors'
}
async function save() {
  const {
    id,
    displayName,
    username,
    title,
    avatarBg,
    mobile,
    directorModules,
    isAdmin,
    isStudent,
    status,
  } = u.value
  const path = '/admin/users/' + id
  if (dialog.value === 'directors')
    await request('/admin/modules/' + mod.value!.moduleCode + '/directors', 'PUT', {
      userIds: selected.value,
    })
  else if (dialog.value === 'status')
    await request(path, 'PATCH', { status: status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })
  else if (dialog.value === 'password')
    await request(path + '/reset-password', 'POST', { newPassword: password.value })
  else {
    if (id && u.value.isCoach && !users.value.find((x) => x.id === id)?.isCoach && !role.value) {
      role.value = await request(path, 'PATCH', { isCoach: true, previewOnly: true })
      dialog.value = 'coach'
      return false
    }
    const result = await request<User>(id ? path : '/admin/users', id ? 'PATCH' : 'POST', {
      displayName,
      username,
      title,
      avatarBg,
      mobile,
      isCoach: !!u.value.isCoach,
      ...(u.value.isCoach
        ? {
            isAdmin: false,
            isStudent: false,
            directorModules: [],
            roleVersion: role.value?.roleVersion,
            confirmRoleChange: !!role.value,
          }
        : { directorModules, isAdmin, isStudent }),
      ...(!id ? { password: password.value } : {}),
    })
    if (result.isStudent && !id && s.current && s.code) {
      try {
        const p = await request<import('../shared/types').WorkbenchPanoramaDTO>(
          '/workbench/' + s.code + '/panorama',
          'GET',
          { termId: s.current.id, userId: result.id },
        )
        const w = p.weeks.find((x) => x.participating)
        join.value =
          result.displayName +
          ' · ' +
          s.mod?.moduleName +
          ' · ' +
          p.targetUser.joinNote +
          (w
            ? ' · 个人截止 ' +
              dateTime(w.submission.deadlineAt) +
              ' · 免做日 ' +
              (p.targetUser.exemptDates.join('、') || '无')
            : ' · 无可执行日')
      } catch (e) {
        warn(e)
      }
    }
  }
  toast('已保存成员与权限设定')
  await s.refresh()
  await load()
}
</script>
<template>
  <p v-if="join" class="hint mb-3">{{ join }}</p>
  <div class="space-y-4">
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <div
        v-for="m in s.modules"
        :key="m.moduleCode"
        class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between"
      >
        <div>
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-slate-900">{{ m.moduleName }}</span><span
              class="text-[10px] px-1.5 py-0.5 rounded font-semibold"
              :class="m.isEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'"
              >{{ m.isEnabled ? '已启用' : '模块未开' }}</span
            >
          </div>
          <div class="mt-2.5 flex flex-wrap gap-1.5">
            <span
              v-for="d in directors(m)"
              :key="d.id"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200"
              >{{ d.displayName
              }}<span class="text-[10px] text-amber-700"
                >({{ d.isStudent ? '兼学员' : '纯总监' }})</span
              ></span
            ><span v-if="!directors(m).length" class="text-xs text-slate-400">{{
              m.isMissingDirector ? '请先指派该模块总监' : '暂未指派该模块总监'
            }}</span>
          </div>
        </div>
        <div class="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
          <span class="text-slate-400">负责锁控、补交与修订</span
          ><button class="text-indigo-600 font-semibold hover:underline" @click="assign(m)">
            指派模块总监 →
          </button>
        </div>
      </div>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div
        class="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70"
      >
        <div>
          <h2 class="text-sm font-bold text-slate-900">全量成员账号与复合身份设定 (含已停用账号)</h2>
          <p class="text-xs text-slate-500">
            支持「普通学员」「纯督导总监(不入报表)」「兼任学员的总监」「系统管理员」自由组合授权；周中新增学员按剩余执行日适用入学宽限。
          </p>
        </div>
        <Roster @saved="load" /><button
          class="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm"
          @click="open('user')"
        >
          + 新增成员账号
        </button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-xs min-w-[940px]">
          <thead>
            <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
              <th class="py-3 px-4 font-semibold">姓名 / 账号 / 企微手机</th>
              <th class="py-3 px-3 font-semibold">状态</th>
              <th class="py-3 px-3 font-semibold">复合角色 & 所辖总监模块</th>
              <th class="py-3 px-3 font-semibold">{{ s.mod?.moduleName }}本周状态</th>
              <th class="py-3 px-4 font-semibold text-right">设定与管理操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200">
            <tr
              v-for="x in users"
              :key="x.id"
              :class="x.status === 'DISABLED' ? 'bg-slate-50/80 text-slate-400' : 'hover:bg-slate-50'"
            >
              <td class="py-3 px-4">
                <div
                  class="font-bold"
                  :class="x.status === 'DISABLED' ? 'text-slate-500 line-through' : 'text-slate-900'"
                >
                  {{ x.displayName }} <span class="font-normal text-slate-400">(@{{ x.username }})</span>
                </div>
                <div class="text-[11px] text-slate-400">
                  {{ x.title }} · 手机 {{ x.mobile || '未填' }}
                </div>
              </td>
              <td class="py-3 px-3">
                <span
                  v-if="x.status === 'ACTIVE'"
                  class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[11px]"
                  >ACTIVE 启用</span
                ><span
                  v-else
                  class="px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 font-semibold text-[11px]"
                  >DISABLED 已停用</span
                >
              </td>
              <td class="py-3 px-3">
                <div class="flex flex-wrap gap-1">
                  <span v-if="x.isCoach" class="badge">教练</span
                  ><span
                    v-else-if="x.isStudent"
                    class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium"
                    >考核学员</span
                  ><span v-else class="text-slate-500">非考核学员</span
                  ><span
                    v-for="m in s.modules.filter((m) => x.directorModules.includes(m.moduleCode))"
                    :key="m.moduleCode"
                    class="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold"
                    >{{ m.moduleName }}总监</span
                  ><span v-if="x.isAdmin" class="px-2 py-0.5 rounded bg-slate-900 text-white font-medium"
                    >系统管理员</span
                  >
                </div>
              </td>
              <td class="py-3 px-3">
                <Light
                  v-if="x.trafficLight"
                  :light="x.trafficLight.light"
                  :label="x.trafficLight.label"
                /><span v-else class="text-slate-400">{{
                  x.status === 'DISABLED' ? '已全局隐藏' : x.isStudent ? '暂无执行周' : '不计入学员报表'
                }}</span>
              </td>
              <td class="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                <button
                  v-if="s.director && x.canUnlock"
                  class="px-2.5 py-1 rounded-md bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 font-semibold"
                  @click="open('unlock', x)"
                >
                  🔓 解锁补交</button
                ><button
                  class="px-2.5 py-1 rounded-md border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-semibold"
                  @click="open('user', x)"
                >
                  ✎ 编辑身份/总监
                </button>
                <template v-if="x.id !== s.user?.id"
                  ><button
                    class="px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    @click="open('password', x)"
                  >
                    重置密码</button
                  ><button
                    class="px-2.5 py-1 rounded-md border font-semibold"
                    :class="
                      x.status === 'ACTIVE'
                        ? 'border-slate-300 text-slate-700'
                        : 'border-emerald-300 bg-emerald-50 text-emerald-700'
                    "
                    @click="open('status', x)"
                  >
                    {{ x.status === 'ACTIVE' ? '停用' : '恢复' }}
                  </button></template
                ><span v-else class="text-[11px] text-slate-400 pl-1">本人防自锁</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <Unlock
      v-if="dialog === 'unlock' && s.current?.currentWeek"
      :user="u"
      :invalid="!users.some((x) => x.id === u.id && x.canUnlock)"
      :term-id="s.current.id"
      :week-start="s.current.currentWeek.weekStart"
      @saved="load"
      @close="dialog = ''"
    />
    <Modal
      v-else-if="dialog === 'directors'"
      :title="'指派【' + mod?.moduleName + '】督导总监'"
      ok="保存总监授权"
      :save="save"
      @close="dialog = ''"
      ><p class="hint">
        总监可巡检、管理本模块锁定与补交、修订已锁内容。非考核学员不计入报表分母。权限变更后需重新登录。
      </p>
      <label
        v-for="x in users.filter((x) => x.status === 'ACTIVE' && !x.isCoach)"
        :key="x.id"
        class="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
        ><span
          ><input type="checkbox" v-model="selected" :value="x.id" /> {{ x.displayName }} ·
          {{ x.title }}</span
        >{{ x.isStudent ? '兼任考核学员' : '非考核学员' }}</label
      ></Modal
    >
    <Modal
      v-else-if="dialog === 'coach' && role"
      title="确认转为教练"
      ok="确认移除并转为教练"
      :save="save"
      @close="dialog = ''"
      ><p class="hint">{{ u.displayName }} 将转为独立巡检与跟进评语身份，不参加考核，原会话失效。</p>
      移除身份：{{ role.removedRoles.map(roleName).join('、') || '无' }}</Modal
    >
    <Modal
      v-else-if="dialog === 'user'"
      :title="
        u.id ? '编辑成员与角色权限 · ' + u.displayName : '新增成员账号 (支持学员 / 模块总监 / 管理员)'
      "
      :save="save"
      :ok="u.id ? '保存成员修改' : '创建成员并初始化参与区间'"
      @close="dialog = ''"
    >
      <div class="grid grid-cols-2 gap-3">
        <label
          >姓名 (display_name)<input
            v-model.trim="u.displayName"
            class="field"
            required
            maxlength="80"
            placeholder="例如：李明轩"
        /></label>
        <label
          >登录用户名 (username)<input
            v-model.trim="u.username"
            class="field"
            required
            maxlength="100"
            :disabled="!!u.id"
            autocomplete="off"
        /></label>
        <label
          >岗位 / 职务说明<input
            v-model="u.title"
            class="field"
            maxlength="100"
            placeholder="例如：华南区域经理"
        /></label>
        <label
          >企微手机号<input
            v-model.trim="u.mobile"
            class="field"
            pattern="1[3-9][0-9]{9}"
            placeholder="13800001234"
        /></label>
      </div>
      <label v-if="!u.id" class="block"
        >初始密码<input
          class="field"
          v-model="password"
          type="password"
          required
          minlength="8"
          autocomplete="new-password"
          placeholder="至少 8 位，首次登录须修改"
      /></label>
      <div class="flex items-center gap-2 flex-wrap text-xs">
        头像色
        <button
          v-for="c in colors"
          :key="c"
          type="button"
          class="text-white rounded-full w-6 h-6"
          :class="c"
          :aria-label="c"
          @click="u.avatarBg = c"
        >
          {{ c === u.avatarBg ? '✓' : '' }}
        </button>
      </div>
      <div class="p-3 rounded-lg bg-slate-50 space-y-2">
        <strong class="text-xs">复合角色身份配置</strong
        ><label class="block my-2"
          ><input
            type="checkbox"
            :disabled="u.id === s.user?.id"
            v-model="u.isCoach"
            @change="clearOtherRoles"
          />
          教练（不参与考核，可巡检并撰写跟进评语，无后台管理权限）</label
        >
        <label class="block"
          ><input type="checkbox" v-model="u.isStudent" :disabled="u.isCoach" /> 纳入考核与报表的学员
          (is_student)</label
        >
        <label class="block"
          ><input type="checkbox" :disabled="u.isCoach || s.user?.id === u.id" v-model="u.isAdmin" />
          系统管理员 (is_admin)</label
        >
      </div>
      <p class="text-xs font-bold">所负责督导的模块总监权限 (可多选)</p>
      <div class="grid grid-cols-2 gap-2">
        <label v-for="m in s.modules" :key="m.moduleCode"
          ><input
            type="checkbox"
            v-model="u.directorModules"
            :disabled="u.isCoach"
            :value="m.moduleCode"
          />
          {{ m.moduleName }}总监</label
        >
      </div>
    </Modal>
    <Modal
      v-else-if="dialog === 'password'"
      :title="'重置密码 · ' + u.displayName"
      :save="save"
      @close="dialog = ''"
      ><label
        >新密码<input
          v-model="password"
          class="field"
          type="password"
          autocomplete="new-password"
          minlength="8"
          required
      /></label>
      <p class="hint">旧会话将立即失效，下次登录必须修改密码。</p></Modal
    >
    <Modal v-else-if="dialog === 'status'" title="确认变更账号状态" :save="save" @close="dialog = ''"
      >{{ u.status === 'ACTIVE' ? '停用后，该学员将从报表和通知中隐藏。确认停用' : '确认恢复' }}
      {{ u.displayName }}？</Modal
    >
  </div>
</template>
