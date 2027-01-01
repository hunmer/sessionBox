import type { HttpGuideAction, PluginAccountState, RouteInfo, QueueAction, TaskEntry, TaskScope, HttpOptionRequest, HttpOption } from '../../shared/plugin-http'
import { ipcRenderer } from 'electron'
import type { PluginMeta, PluginsDirInfo } from './types'

export function createPluginApi() {
  return {
    openHttpDebug: (pluginId?: string): Promise<void> => ipcRenderer.invoke('plugin:http-open', pluginId),
    httpGuide: (pluginId: string, action: HttpGuideAction): Promise<string> => ipcRenderer.invoke('plugin:http-guide', pluginId, action),
    httpList: (): Promise<Array<{ pluginId: string; pageSite?: string; base: string; routes: string[]; metadata: Record<string, RouteInfo> }>> =>
      ipcRenderer.invoke('plugin:http-list'),
    httpOptions: (request: HttpOptionRequest): Promise<HttpOption[]> =>
      ipcRenderer.invoke('plugin:http-options', request),
    httpImage: (pluginId: string, route: string, page: string, job: string, index: number): Promise<{ mime: string; bytes: Uint8Array }> =>
      ipcRenderer.invoke('plugin:http-image', pluginId, route, page, job, index),
    httpAccount: (pluginId: string, page: string): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('plugin:http-account', pluginId, page),
    httpSend: (request: { requestId?: number; pageAction?: { page: string; action: string }; pluginId: string; method: string; path: string; headers: Record<string, string>; body: string | Uint8Array }):
      Promise<{ status: number; headers: Record<string, string>; text: string; bytes?: Uint8Array }> =>
      ipcRenderer.invoke('plugin:http-send', request),
    httpTasks: (scope: TaskScope, action: QueueAction): Promise<{
      id?: string; entries: TaskEntry[]; result?: { status: number; headers: Record<string, string>; text: string }
    }> => ipcRenderer.invoke('plugin:http-tasks', scope, action),
    httpCancel: (): Promise<void> => ipcRenderer.invoke('plugin:http-cancel'),
    list: (): Promise<PluginMeta[]> => ipcRenderer.invoke('plugin:list'),
    getDir: (): Promise<PluginsDirInfo> => ipcRenderer.invoke('plugin:get-dir'),
    setDir: (dir: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('plugin:set-dir', dir),
    pickDir: (): Promise<string | null> => ipcRenderer.invoke('plugin:pick-dir'),
    enable: (pluginId: string): Promise<void> => ipcRenderer.invoke('plugin:enable', pluginId),
    disable: (pluginId: string): Promise<void> => ipcRenderer.invoke('plugin:disable', pluginId),
    getView: (pluginId: string): Promise<string | null> => ipcRenderer.invoke('plugin:get-view', pluginId),
    getIcon: (pluginId: string): Promise<string | null> => ipcRenderer.invoke('plugin:get-icon', pluginId),
    importZip: (): Promise<{ success: boolean; pluginName?: string; error?: string }> =>
      ipcRenderer.invoke('plugin:import-zip'),
    openFolder: (): Promise<void> => ipcRenderer.invoke('plugin:open-folder'),
    install: (url: string): Promise<{ success: boolean; pluginName?: string; error?: string }> =>
      ipcRenderer.invoke('plugin:install', url),
    uninstall: (pluginId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('plugin:uninstall', pluginId),
    account: (pluginId: string, choice?: string): Promise<PluginAccountState | null> =>
      ipcRenderer.invoke('plugin:account', pluginId, choice),
    showMenu: (): Promise<void> => ipcRenderer.invoke('plugin:menu'),
    followLog: (): Promise<void> => ipcRenderer.invoke('plugin:follow-log'),
    openDefault: (pluginId: string, workbench = false): Promise<void> => ipcRenderer.invoke('plugin:open-default', pluginId, workbench),
    openLog: (pluginId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('plugin:open-log', pluginId)
  }
}
