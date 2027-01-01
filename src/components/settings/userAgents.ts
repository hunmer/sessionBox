import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'

interface UserAgentOption {
  label: string
  value: string
}

const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0'
export const userAgentPresets: UserAgentOption[] = [
  { label: 'Chrome · Windows', value: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36` },
  { label: 'Chrome · macOS', value: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome} Safari/537.36` },
  { label: 'Chrome · Android', value: `Mozilla/5.0 (Linux; Android 10; K) ${chrome} Mobile Safari/537.36` },
  { label: 'Safari · iPhone', value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' },
  { label: 'Firefox · Windows', value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0' }
]

export function useUserAgents() {
  const saved = useLocalStorage<UserAgentOption[]>('sessionbox:user-agents', [])
  const options = computed(() => [...userAgentPresets, ...saved.value])
  return { saved, options }
}

export function getUserAgentChoice(value: string, options: UserAgentOption[]) {
  if (!value) return 'default'
  return options.some(item => item.value === value) ? `ua:${value}` : 'custom'
}

export function resolveUserAgent(choice: string, custom: string) {
  if (choice === 'custom') return custom.trim() || undefined
  return choice.startsWith('ua:') ? choice.slice('ua:'.length) : undefined
}
