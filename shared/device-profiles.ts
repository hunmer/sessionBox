export type DeviceKind = 'phone' | 'tablet' | 'desktop'
export interface DeviceSize { width: number; height: number }
// 普通尺寸来自边缘拖动，菜单输入和旋转不受拖动开关限制。
export type DeviceResize = boolean | DeviceSize | 'rotate' | { custom: DeviceSize }
export interface DeviceState extends DeviceSize {
  id: string
  kind: DeviceKind
  resizable: boolean
}

export const quickPhone: DeviceState = { id: 'quick', kind: 'phone', width: 390, height: 844, resizable: false }

const ios = (tablet: boolean) =>
  `Mozilla/5.0 (${tablet ? 'iPad; CPU OS' : 'iPhone; CPU iPhone OS'} 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1`
const chrome = (platform: string, mobile = false) =>
  `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0${mobile ? ' Mobile' : ''} Safari/537.36`
const windows = chrome('Windows NT 10.0; Win64; x64')

// 使用 CSS 像素，型号共用系统浏览器时 UA 也相同。
export const deviceProfiles: (Omit<DeviceState, 'resizable'> & { name: string; ua: string })[] = [
  { id: 'iphone-se', kind: 'phone', name: 'iPhone SE', width: 375, height: 667, ua: ios(false) },
  { id: 'iphone-15', kind: 'phone', name: 'iPhone 15', width: 393, height: 852, ua: ios(false) },
  { id: 'iphone-max', kind: 'phone', name: 'iPhone 15 Pro Max', width: 430, height: 932, ua: ios(false) },
  { id: 'pixel-7', kind: 'phone', name: 'Pixel 7', width: 412, height: 915, ua: chrome('Linux; Android 13; Pixel 7', true) },
  { id: 'galaxy-s22', kind: 'phone', name: 'Galaxy S22', width: 360, height: 780, ua: chrome('Linux; Android 13; SM-S901B', true) },
  { id: 'ipad-mini', kind: 'tablet', name: 'iPad mini', width: 744, height: 1133, ua: ios(true) },
  { id: 'ipad-air', kind: 'tablet', name: 'iPad Air', width: 820, height: 1180, ua: ios(true) },
  { id: 'ipad-pro', kind: 'tablet', name: 'iPad Pro 12.9″', width: 1024, height: 1366, ua: ios(true) },
  { id: 'galaxy-tab', kind: 'tablet', name: 'Galaxy Tab S8', width: 800, height: 1280, ua: chrome('Linux; Android 13; SM-X700') },
  { id: 'laptop', kind: 'desktop', name: 'Windows 笔记本', width: 1366, height: 768, ua: windows },
  { id: 'macbook', kind: 'desktop', name: 'MacBook Air 13″', width: 1470, height: 956, ua: chrome('Macintosh; Intel Mac OS X 10_15_7') },
  { id: 'full-hd', kind: 'desktop', name: 'Windows 全高清', width: 1920, height: 1080, ua: windows },
  { id: 'qhd', kind: 'desktop', name: 'Windows 2K', width: 2560, height: 1440, ua: windows }
]
