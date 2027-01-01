import { ipcRenderer } from 'electron'

declare const window: EventTarget

// 仅转发页面标识，不向插件暴露 Electron 或宿主 API。
ipcRenderer.on('plugin:account-change', (_event, value: string) => {
  window.dispatchEvent(new CustomEvent('sessionbox:account-change', { detail: value }))
})
