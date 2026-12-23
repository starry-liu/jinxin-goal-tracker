<script setup lang="ts">
import type { LayerLock } from '../shared/types'
import { dateTime } from './session'
defineProps<{ lock: LayerLock; level: string }>()
const names: Record<string, string> = {
  READ_ONLY: '封存或只读',
  MANUAL_OPEN: '手动开放',
  MANUAL_LOCK: '手动锁定',
  AUTO_OPEN: '自动锁前',
  AUTO_LOCK: '自动锁定',
  ONBOARDING: '入学宽限',
  MAKEUP: '授权补交',
  FIRST_ENTRY: '首次建档',
  ADMIN: '授权补交',
  REACTIVATION: '恢复补交',
}
</script>
<template>
  <span
    class="text-[11px] block leading-5 tabular-nums"
    :class="lock.locked ? 'text-amber-800' : 'text-slate-600'"
    >{{ level }} {{ lock.locked ? '🔒 已锁' : '可编排' }} ·
    {{ lock.scope === 'ALL' ? '全员' : lock.scope === 'USER' ? '个人' : ''
    }}{{ names[lock.source] || lock.source }} · {{ lock.expiresAt ? '至 ' : '自动锁 '
    }}{{ dateTime(lock.expiresAt || lock.automaticAt) }}</span
  >
</template>
