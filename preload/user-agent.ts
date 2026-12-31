import { contextBridge } from 'electron'

declare const location: { protocol: string }

// 与请求头使用同一桌面品牌。保留原生 UAData 对象及内核对高熵字段的授权判断。
function applyDesktopBrands() {
  if (!/^https?:$/.test(location.protocol)) return
  const data = (navigator as Navigator & { userAgentData?: {
    brands: { brand: string, version: string }[]
    mobile: boolean
  } }).userAgentData
  if (!data || data.mobile || data.brands.some(b => b.brand === 'Google Chrome')) return
  const major = data.brands.find(b => b.brand === 'Chromium')?.version
  if (!major || !navigator.userAgent.endsWith(` Chrome/${major}.0.0.0 Safari/537.36`)) return

  const brands = (version: string, other: string) => [
    { brand: 'Chromium', version },
    { brand: 'Google Chrome', version },
    { brand: 'Not_A Brand', version: other }
  ]
  const low = () => brands(major, '8')
  const frozen = Object.freeze(low().map(item => Object.freeze(item)))
  const proto = Object.getPrototypeOf(data)
  const { toJSON, getHighEntropyValues } = proto
  Object.defineProperty(proto, 'brands', { get() { return frozen } })
  proto.toJSON = function () {
    return { ...toJSON.call(this), brands: low() }
  }
  proto.getHighEntropyValues = async function (...args: unknown[]) {
    const result = await getHighEntropyValues.apply(this, args)
    result.brands = low()
    const version = result.fullVersionList?.find((b: { brand: string }) => b.brand === 'Chromium')?.version
    if (version) result.fullVersionList = brands(version, '8.0.0.0')
    return result
  }
}

if (process.contextIsolated) contextBridge.executeInMainWorld({ func: applyDesktopBrands })
