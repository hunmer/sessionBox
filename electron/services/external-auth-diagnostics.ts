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
