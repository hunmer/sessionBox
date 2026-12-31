import type { WebContents } from 'electron'
import type { ExternalAuthResult } from '../../shared/models'

interface LoginObservation {
  status: NonNullable<ExternalAuthResult['loginStatus']>
  localStorageCount?: number | null
  indexedDBCount?: number | null
  reason?: string
}

// 仅在目标站隔离世界中观察可见控件和存储数量，不读取条目或返回页面文本。
export const midjourneyProbe = String.raw`
(async () => {
  if (location.origin !== 'https://www.midjourney.com') return { status: 'unknown', reason: 'other-origin' }
  let signIn = false
  let signOut = false
  for (const el of document.querySelectorAll('button, a, [role="button"], [role="menuitem"]')) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const label = (el.getAttribute('aria-label') || el.textContent || '').trim()
    if (/^(?:sign\s*in|log\s*in|登录|登入|登入帳戶|使用 Google 登录|continue with google)$/i.test(label)) signIn = true
    if (/^(?:sign\s*out|log\s*out|退出登录|登出|登出帳戶)$/i.test(label)) signOut = true
  }
  const status = signIn === signOut ? 'unknown' : signIn ? 'signed-out' : 'signed-in'
  let localStorageCount = null
  let indexedDBCount = null
  try { localStorageCount = localStorage.length } catch {}
  try { indexedDBCount = (await indexedDB.databases()).length } catch {}
  return { status, localStorageCount, indexedDBCount }
})()`

export async function verifyMidjourneyLogin(wc: WebContents): Promise<LoginObservation> {
  let last: LoginObservation = { status: 'unknown' }
  // 页面加载后仍可能切换登录状态，等连续两次结果一致再提示。
  for (let attempt = 0; attempt < 6; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 600))
    if (wc.isDestroyed()) return { status: 'unknown', reason: 'closed' }
    const url = wc.getURL()
    if (!url.startsWith('https://www.midjourney.com/')) {
      return { status: 'unknown', reason: 'other-origin' }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const sample: LoginObservation = await Promise.race([
        wc.executeJavaScriptInIsolatedWorld(1001, [{ code: midjourneyProbe }]),
        new Promise((_, reject) => { timer = setTimeout(reject, 1500) })
      ])
      if (wc.isDestroyed() || wc.getURL() !== url) return { status: 'unknown', reason: 'navigated' }
      if (sample.status !== 'unknown' && sample.status === last.status) return sample
      last = sample
    } catch {
      return { status: 'unknown', reason: 'probe-failed' }
    } finally {
      clearTimeout(timer)
    }
  }
  return { ...last, status: 'unknown', reason: 'no-stable-control' }
}
