<script setup lang="ts">
import InstallButton from './InstallButton.vue'
import { ref, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSession, problem } from './session'
const s = useSession(),
  route = useRoute(),
  router = useRouter()
const login = computed(() => route.path === '/login'),
  setup = computed(
    () =>
      !login.value &&
      s.token &&
      JSON.parse(atob(s.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).setup,
  )
const username = ref(''),
  password = ref(''),
  newPassword = ref(''),
  again = ref(''),
  busy = ref(false),
  error = ref('')
async function submit() {
  if (busy.value) return
  error.value = ''
  if (!login.value && newPassword.value !== again.value) {
    error.value = '两次输入的新密码不一致'
    return
  }
  busy.value = true
  try {
    await s.authenticate(
      route.path,
      login.value
        ? { username: username.value.trim(), password: password.value }
        : { ...(!setup.value ? { oldPassword: password.value } : {}), newPassword: newPassword.value },
    )
    const q = String(route.query.redirect || '')
    const target = /^\/(reports|workbench|admin|today)(\?|$)/.test(q) ? q : '/reports'
    await router.replace(
      s.user?.mustChangePassword ? { path: '/change-password', query: { redirect: target } } : target,
    )
  } catch (e) {
    error.value = problem(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <main class="auth-page min-h-screen flex flex-col items-center justify-center gap-4 p-4">
    <form class="panel w-full max-w-sm space-y-4 sm:p-7" @submit.prevent="submit">
      <div class="flex items-center gap-3">
        <div class="bg-indigo-600 text-white font-bold rounded-lg p-2.5 shadow-sm">尽心</div>
        <div>
          <h1 class="font-bold">尽心致胜</h1>
          <p class="text-xs text-slate-500">学员目标管理与数据报表系统</p>
        </div>
      </div>
      <h2 class="border-t pt-4 font-bold text-lg">
        {{ login ? '登录' : s.user?.mustChangePassword ? '首次登录，请修改密码' : '修改密码' }}
      </h2>
      <label v-if="login" class="block"
        >登录账号<input class="field" v-model="username" autocomplete="username" required
      /></label>
      <label v-if="!setup" class="block"
        >{{ login ? '密码' : '原密码'
        }}<input
          class="field"
          type="password"
          v-model="password"
          autocomplete="current-password"
          required
      /></label>
      <template v-if="!login"
        ><label class="block"
          >新密码<input
            v-model="newPassword"
            class="field"
            type="password"
            autocomplete="new-password"
            minlength="8"
            required
            placeholder="至少 8 位，不能与原密码相同"
        /></label>
        <label class="block"
          >确认新密码<input
            class="field"
            type="password"
            v-model="again"
            autocomplete="new-password"
            required /></label
      ></template>
      <p role="alert" class="text-rose-600 text-xs" v-if="error">{{ error }}</p>
      <button class="primary w-full py-2.5 text-sm" :disabled="busy">
        {{ login ? '登录' : '确认修改密码' }}
      </button>
      <button
        type="button"
        v-if="!login && !s.user?.mustChangePassword"
        @click="router.back()"
        class="btn w-full"
      >
        返回
      </button>
      <button
        type="button"
        class="btn w-full"
        v-if="s.user?.mustChangePassword"
        @click="
          () => {
            s.clear()
            router.replace('/login')
          }
        "
      >
        返回登录
      </button>
    </form>
    <InstallButton v-if="login" />
  </main>
</template>
