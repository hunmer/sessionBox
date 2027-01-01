import { ref } from 'vue'

export interface Preset { id: string; name: string; enabled: boolean; stepCount: number; initialUrl?: string; kind?: string }

export const recordings = ref<Preset[]>([])

export async function refreshRecordings() {
  recordings.value = await window.api.debugger.listActionPresets()
}

export function siteKey(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return host || ''
  } catch {
    return ''
  }
}
