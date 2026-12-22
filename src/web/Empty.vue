<script setup lang="ts">
import { useSession } from './session'
defineProps<{ text?: string }>()
const s = useSession()
</script>
<template>
  <section class="panel py-12 text-center text-sm text-slate-500 space-y-3">
    <p>
      {{
        text ||
        (!s.term
          ? '当前尚无活跃学期 · 请管理员在系统设定后台确认排期'
          : !s.code
            ? '暂无启用模块'
            : '暂无启用学员，请管理员添加参与考核的学员')
      }}
    </p>
    <RouterLink
      v-if="s.user?.isAdmin"
      :to="{ path: '/admin', query: { tab: s.term ? 'users' : 'terms' } }"
      class="primary inline-block"
      >前往系统设定后台</RouterLink
    >
  </section>
</template>
