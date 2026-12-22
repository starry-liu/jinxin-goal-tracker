/// <reference types="vite/client" />
import { ref, shallowRef } from 'vue'

interface InstallEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const standalone = window.matchMedia('(display-mode: standalone)')
export const installed = ref(
  standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true,
)
export const installPrompt = shallowRef<InstallEvent>()

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  installPrompt.value = event as InstallEvent
})
function markInstalled() {
  installed.value = true
  installPrompt.value = undefined
}
window.addEventListener('appinstalled', markInstalled)
standalone.addEventListener?.('change', (event) => {
  if (event.matches) markInstalled()
})

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  const register = () => navigator.serviceWorker.register('/sw.js').catch(() => {})
  if (document.readyState === 'complete') void register()
  else window.addEventListener('load', register, { once: true })
}
