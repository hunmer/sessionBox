// 只记录 Electron 拒绝写入的已知分类，禁止将原始异常、Cookie 或站点数据拼到日志中。
const exclusionCodes = new Set([
  'HTTP_ONLY', 'SECURE_ONLY', 'DOMAIN_MISMATCH', 'NOT_ON_PATH', 'SAMESITE_STRICT',
  'SAMESITE_LAX', 'SAMESITE_UNSPECIFIED_TREATED_AS_LAX', 'SAMESITE_NONE_INSECURE',
  'USER_PREFERENCES', 'FAILURE_TO_STORE', 'NONCOOKIEABLE_SCHEME', 'OVERWRITE_SECURE',
  'OVERWRITE_HTTP_ONLY', 'INVALID_DOMAIN', 'INVALID_PREFIX', 'INVALID_PARTITIONED',
  'NAME_VALUE_PAIR_EXCEEDS_MAX_SIZE', 'ATTRIBUTE_VALUE_EXCEEDS_MAX_SIZE', 'DOMAIN_NON_ASCII',
  'PORT_MISMATCH', 'SCHEME_MISMATCH', 'SHADOWING_DOMAIN', 'DISALLOWED_CHARACTER',
  'THIRD_PARTY_PHASEOUT', 'NO_COOKIE_CONTENT', 'ANONYMOUS_CONTEXT', 'INVALID_PATH',
  'AMBIGUOUS_SERIALIZATION', 'INVALID_HOST', 'THIRD_PARTY_BLOCKED_WITHIN_FIRST_PARTY_SET'
])

export function cookieFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'UNKNOWN'
  const reasons = [...error.message.matchAll(/\bEXCLUDE_([A-Z_]+)\b/g)]
    .map(match => match[1]).filter(reason => exclusionCodes.has(reason))
  if (reasons.length) return [...new Set(reasons)].sort().join('+')
  return error instanceof TypeError ? 'INVALID_ARGUMENT' : 'UNKNOWN'
}

export interface StorageCounts {
  localStorageCount: number | null
  indexedDBCount: number | null
}

function count(value?: number | null): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function counts(sample?: Partial<StorageCounts> | null): StorageCounts {
  return { localStorageCount: count(sample?.localStorageCount), indexedDBCount: count(sample?.indexedDBCount) }
}

export function storageComparison(source?: Partial<StorageCounts>, target?: Partial<StorageCounts>) {
  const external = counts(source)
  const sessionBox = counts(target)
  const diff = (key: keyof StorageCounts) => {
    const a = external[key]
    const b = sessionBox[key]
    return a === null || b === null ? null : b - a
  }
  return { external, sessionBox, delta: { localStorageCount: diff('localStorageCount'), indexedDBCount: diff('indexedDBCount') } }
}

export const storageProbe = `(async () => {
  if (location.origin !== 'https://www.midjourney.com') return null
  let localStorageCount = null
  let indexedDBCount = null
  try { localStorageCount = localStorage.length } catch {}
  try { indexedDBCount = (await indexedDB.databases()).length } catch {}
  return { localStorageCount, indexedDBCount }
})()`

interface DiagnosticClient {
  send<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T>
}

// 外部浏览器正常退出后，专用配置只剩空白页。访问同源静态文档，不加载 MJ 应用或登录页。
export async function sampleExternalStorage(client: DiagnosticClient) {
  const url = 'https://www.midjourney.com/robots.txt'
  let stage = 'navigation'
  try {
    const document = await client.send<{ frameId: string; errorText?: string }>('Page.navigate', { url }, 3000)
    if (document.errorText || !document.frameId) return { ...counts(), reason: 'navigation' }
    stage = 'isolated-world'
    const world = await client.send<{ executionContextId: number }>(
      'Page.createIsolatedWorld', { frameId: document.frameId, worldName: 'storage-counts' }, 1000
    )
    stage = 'probe'
    const response = await client.send<{ result?: { value?: StorageCounts | null } }>('Runtime.evaluate', {
      expression: storageProbe, contextId: world.executionContextId, awaitPromise: true, returnByValue: true
    }, 1500)
    const value = response.result?.value
    const sample = counts(value)
    if (!value) return { ...sample, reason: value === null ? 'other-origin' : 'probe' }
    if (sample.localStorageCount === null || sample.indexedDBCount === null) return { ...sample, reason: 'unavailable' }
    return sample
  } catch {
    return { ...counts(), reason: stage }
  }
}
