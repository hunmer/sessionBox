const GOOGLE_LOGIN_HOSTS = ['accounts.google.com', 'accounts.google.cn']

export function isGoogleLoginHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return GOOGLE_LOGIN_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

// Chrome 需要从站点重新发起授权，不能复用 WebView 的 Google 登录流程。
export function midjourneyLoginPage(authUrl: string, lastUrl?: string, pageUrl?: string): string | undefined {
  const origin = 'https://www.midjourney.com'
  try {
    const auth = new URL(authUrl)
    // 在站内确认使用 Chrome 时，当前页可能是登录页或 Firebase 中转页。
    if (auth.origin === origin) return origin + '/imagine'
    if (auth.protocol !== 'https:' || !isGoogleLoginHost(auth.hostname)) return
    if (auth.searchParams.get('redirect_uri')?.split('?')[0] !== origin + '/__/auth/handler') return
  } catch {
    return
  }
  for (const value of [lastUrl, pageUrl]) {
    if (!value || !URL.canParse(value)) continue
    const url = new URL(value)
    if (url.origin === origin && !url.pathname.startsWith('/__/auth/')) return origin + url.pathname
  }
  return origin + '/'
}
