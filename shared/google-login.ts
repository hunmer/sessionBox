export function isGoogleAuthUrl(url?: string): boolean {
  if (!url) return false
  const target = URL.parse(url)
  return target?.protocol === 'https:'
    && (target.hostname === 'accounts.google.com' || target.hostname === 'accounts.google.cn')
}
