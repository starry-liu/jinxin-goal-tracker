<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSession, request, toast } from './session'
import { roles, status, type Account } from './classes'
import { useRead } from './growth'
import Modal from './Modal.vue'
const s = useSession(),
  url = '/admin/accounts'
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
const { data, load } = useRead(() => request<Account[]>(url))
const filter = ref(''),
  dialog = ref(''),
  password = ref('')
const rows = computed(() =>
  data.value?.filter((x) =>
    [x.username, x.displayName, x.title].join(' ').includes(filter.value.trim()),
  ),
)
const blank = () => ({
  id: 0,
  username: '',
  displayName: '',
  title: '',
  mobile: '',
  avatarBg: colors[0],
  isAdmin: false,
  status: 'ACTIVE',
})
const user = ref(blank())
function open(action: string, x = blank()) {
  user.value = { ...x }
  password.value = ''
  dialog.value = action
}
async function save() {
  const { id, status, username, displayName, title, mobile, avatarBg, isAdmin } = user.value
  const path = url + '/' + id
  if (dialog.value === '重置密码')
    await request(path + '/reset-password', 'POST', { newPassword: password.value })
  else if (dialog.value === '停用账号' || dialog.value === '启用账号')
    await request(path, 'PATCH', { status: status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })
  else
    await request(id ? path : url, id ? 'PATCH' : 'POST', {
      username,
      displayName,
      title,
      mobile,
      avatarBg,
      isAdmin,
      ...(id ? {} : { password: password.value }),
    })
  toast(id ? '账号已更新' : '账号已创建，请到成员与角色选入本班')
  await load()
  if (id === s.user?.id) await s.refresh()
}
</script>
<template>
  <section class="panel growth">
    <div class="actions justify-between">
      <h2>人员账号库 · 全局</h2>
      <input class="btn" v-model="filter" placeholder="搜索登录名、姓名、岗位" /><button
        class="primary"
        @click="open('新建账号')"
      >
        新建账号
      </button>
    </div>
    <p class="hint">
      创建账号不会自动加入任何班级，请到对应班级的【成员与角色】中选入。停用账号将禁止访问所有班级。
    </p>
    <article class="actions border-t pt-3" v-for="x in rows" :key="x.id">
      <b class="size-8 rounded-full grid place-items-center text-white" :class="x.avatarBg">{{
        x.displayName[0]
      }}</b>
      <div class="flex-1 min-w-40">
        <strong :class="{ 'line-through': x.status !== 'ACTIVE' }"
          >{{ x.displayName }} · {{ x.username }}</strong
        >
        {{ x.title }} {{ x.isAdmin ? '系统管理员' : '' }}
        <div>
          <span v-if="!x.memberships.length" class="text-slate-500">尚未入班</span
          ><span class="badge mr-1" v-for="m in x.memberships"
            >{{ m.name }} · {{ roles(m) }}（{{ status[m.memberStatus] }}）</span
          >
        </div>
      </div>
      <button class="btn" @click="open('编辑账号', x)">编辑资料</button>
      <template v-if="s.user?.id !== x.id"
        ><button class="btn" @click="open('重置密码', x)">重置密码</button
        ><button class="btn" @click="open(x.status === 'ACTIVE' ? '停用账号' : '启用账号', x)">
          {{ x.status === 'ACTIVE' ? '停用账号' : '启用账号' }}
        </button></template
      >
    </article>
    <Modal v-if="dialog" :title="dialog" :save="save" ok="确认保存" @close="dialog = ''">
      <div class="growth">
        <template v-if="['新建账号', '编辑账号'].includes(dialog)">
          <label
            v-for="(name, k) in {
              username: '登录名',
              displayName: '姓名',
              title: '岗位',
              mobile: '企微手机号',
            }"
            >{{ name
            }}<input
              class="field"
              :required="k === 'username' || k === 'displayName'"
              v-model.trim="user[k]"
          /></label>
          <div class="actions">
            头像色<button
              v-for="color in colors"
              type="button"
              class="size-7 rounded-full text-white"
              :aria-label="color"
              :class="color"
              @click="user.avatarBg = color"
            >
              {{ user.avatarBg === color ? '✓' : '' }}
            </button>
          </div>
          <label
            ><input type="checkbox" v-model="user.isAdmin" :disabled="user.id === s.user?.id" />
            系统管理员</label
          ></template
        >
        <p v-else>{{ user.displayName }}（{{ user.username }}） · 此操作影响所有班级</p>
        <label v-if="!user.id || dialog === '重置密码'"
          >{{ user.id ? '新密码' : '初始密码'
          }}<input
            class="field"
            type="password"
            autocomplete="new-password"
            required
            v-model="password"
        /></label></div
    ></Modal>
  </section>
</template>
