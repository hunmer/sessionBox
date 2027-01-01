import type { RouteInfo } from '../../shared/plugin-http'
import type { PluginInfo } from '../../shared/models'
export type { PluginInfo, PluginMeta } from '../../shared/models'

/** 插件运行时实例 */
export interface PluginInstance {
  id: string
  dir: string
  info: PluginInfo
  enabled: boolean
  module: any
  context: PluginContext
  storage: import('./plugin-storage').PluginStorage
  /** 清理该插件注册的所有事件监听器 */
  cleanupEvents: () => void
}

/** 插件上下文 API */
export interface PluginContext {
  session: import('./session-service').SessionService
  sessionServer: { start(): { port: number; token: string }; stop(): void }
  /** 由宿主监听端口，路径相对于 /api/{插件 ID} */
  http: {
    route(method: string, path: string, handler: import('./plugin-gateway').RouteHandler, info?: RouteInfo): void
    mount(factory: (config: { bridgeUrl: string; bridgeToken: string; serviceUrl: string }) =>
      Record<string, import('./plugin-gateway').RouteHandler | (RouteInfo & { handler: import('./plugin-gateway').RouteHandler })>): void
    stop(): void
  }
  /** 统一 API 网关：注册后外部可经 /api/{pluginId}/** 访问本插件服务（bridge 端口 127.0.0.1） */
  gateway: {
    register(port: number): void
    unregister(): void
  }
  events: {
    on(event: string, handler: (...args: any[]) => void): void
    once(event: string, handler: (...args: any[]) => void): void
    off(event: string, handler: (...args: any[]) => void): void
    emit(event: string, ...args: any[]): void
  }
  storage: {
    get(key: string): Promise<any>
    set(key: string, value: any): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
    keys(): Promise<string[]>
  }
  plugin: PluginInfo
  logger: {
    info(msg: string, ...args: any[]): void
    warn(msg: string, ...args: any[]): void
    error(msg: string, ...args: any[]): void
  }
  /** 向渲染进程发送消息（通过 mainWindow.webContents.send） */
  sendToRenderer(channel: string, ...args: any[]): void
}
