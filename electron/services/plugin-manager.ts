import { join, basename, resolve } from 'path'
import { pathToFileURL } from 'node:url'
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { app, BrowserWindow, shell, dialog } from 'electron'
import { resolveAccount } from './plugin-accounts'
import { webviewManager } from './webview-manager'
import { listPages, getSessionApiSettings, getCustomPluginsDir, setCustomPluginsDir } from './store'
import AdmZip from 'adm-zip'
import { pluginEventBus } from './plugin-event-bus'
import { PluginStorage } from './plugin-storage'
import { createPluginContext } from './plugin-context'
import { pluginGateway } from './plugin-gateway'
import { openLogWindow, openPluginShell } from './plugin-windows'
import { ensurePluginLog } from './plugin-log'
import type { PluginInfo, PluginMeta, PluginInstance } from './plugin-types'

/** 按魔术字节嗅探图片 MIME（与 favicon-cache.ts 的 detectImageType 同思路），兜底 png */
function sniffImageMime(buf: Buffer): string {
  if (buf.length >= 12) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif'
    if (buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp'
    if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) return 'image/x-icon'
  }
  const head = buf.toString('utf8', 0, Math.min(buf.length, 256)).trimStart()
  if (head.startsWith('<?xml') || head.startsWith('<svg')) return 'image/svg+xml'
  return 'image/png'
}

class PluginManager {
  private plugins: Map<string, PluginInstance> = new Map()
  private disabledIds: Set<string> = new Set()
  private userDataPath: string
  private pluginsDir: string
  private mainWindow: BrowserWindow | null = null

  constructor() {
    this.userDataPath = app.getPath('userData')
    // 自定义目录优先；否则开发环境从项目 resources/plugins/ 加载，生产环境从 {userData}/plugins/ 加载
    this.pluginsDir = getCustomPluginsDir() || this.getDefaultPluginsDir()
    this.loadDisabledList()
  }

  /** 默认插件目录（未自定义时生效） */
  getDefaultPluginsDir(): string {
    return app.isPackaged
      ? join(this.userDataPath, 'plugins')
      : join(__dirname, '../../resources/plugins')
  }

  /** 当前生效的插件目录 */
  getPluginsDir(): string {
    return this.pluginsDir
  }

  /** 是否使用了自定义插件目录 */
  isCustomPluginsDir(): boolean {
    return !!getCustomPluginsDir()
  }

  /**
   * 切换插件目录并重新加载全部插件
   * @param dir 新目录绝对路径；传空字符串恢复默认目录
   */
  setPluginsDir(dir: string): { success: boolean; error?: string } {
    const target = dir ? resolve(dir) : this.getDefaultPluginsDir()
    if (dir) {
      if (!existsSync(target) || !statSync(target).isDirectory()) {
        return { success: false, error: `目录不存在: ${target}` }
      }
    }
    setCustomPluginsDir(dir)
    if (target === this.pluginsDir) {
      return { success: true }
    }
    console.log(`[PluginManager] 切换插件目录: ${this.pluginsDir} -> ${target}`)
    // 卸载全部插件后从新目录重新加载
    this.shutdown()
    this.pluginsDir = target
    if (existsSync(this.pluginsDir)) {
      this.loadAll()
    }
    return { success: true }
  }

  private loadDisabledList(): void {
    const filePath = join(this.userDataPath, 'plugin-data', 'disabled.json')
    try {
      if (existsSync(filePath)) {
        const ids: string[] = JSON.parse(readFileSync(filePath, 'utf-8'))
        this.disabledIds = new Set(ids)
      }
    } catch {
      this.disabledIds = new Set()
    }
  }

  private saveDisabledList(): void {
    const dir = join(this.userDataPath, 'plugin-data')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const filePath = join(dir, 'disabled.json')
    writeFileSync(filePath, JSON.stringify([...this.disabledIds], null, 2), 'utf-8')
  }

  /** 扫描并加载所有插件 */
  loadAll(): void {
    if (!existsSync(this.pluginsDir)) return
    const entries = readdirSync(this.pluginsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const pluginDir = join(this.pluginsDir, entry.name)
      try {
        this.load(pluginDir)
      } catch (err) {
        console.error(`[PluginManager] 加载插件失败: ${pluginDir}`, err)
      }
    }
  }

  /** 设置主窗口引用（供插件 sendToRenderer 使用） */
  setMainWindow(win: BrowserWindow): void {
    this.mainWindow = win
  }

  /** 加载单个插件目录 */
  load(pluginDir: string): void {
    const infoPath = join(pluginDir, 'info.json')
    const mainPath = join(pluginDir, 'main.js')
    if (!existsSync(infoPath) || !existsSync(mainPath)) return

    const raw = readFileSync(infoPath, 'utf-8')
    const info: PluginInfo = JSON.parse(raw)

    if (!info.id || !info.name || !info.version || !info.description || !info.author?.name) {
      throw new Error(`插件 ${pluginDir} 的 info.json 缺少必需字段`)
    }

    if (this.plugins.has(info.id)) {
      console.warn(`[PluginManager] 插件 ${info.id} 已加载，跳过`)
      return
    }

    // 检查版本兼容性
    if (info.minAppVersion) {
      const appVersion = app.getVersion()
      if (appVersion < info.minAppVersion) {
        console.warn(
          `[PluginManager] 插件 ${info.name} 要求最低版本 ${info.minAppVersion}，当前 ${appVersion}`
        )
        return
      }
    }

    const storage = new PluginStorage(info.id, this.userDataPath)
    const { context, cleanupEvents } = createPluginContext(info, storage, pluginEventBus, () => this.mainWindow)
    try {
      ensurePluginLog(this.userDataPath, info.id)
    } catch (err) {
      console.error(`[PluginManager] 插件日志初始化失败: ${info.name}`, err)
    }
    const isDisabled = this.disabledIds.has(info.id)
    const pluginModule = require(mainPath)

    const instance: PluginInstance = {
      id: info.id,
      dir: pluginDir,
      info,
      enabled: !isDisabled,
      module: pluginModule,
      context,
      storage,
      cleanupEvents
    }

    this.plugins.set(info.id, instance)

    if (!isDisabled && typeof pluginModule.activate === 'function') {
      try {
        pluginModule.activate(context)
        context.logger.info('插件已激活 v%s', info.version)
        console.log(`[PluginManager] 插件已激活: ${info.name} v${info.version}`)
      } catch (err) {
        context.logger.error('插件激活失败', err)
        console.error(`[PluginManager] 插件激活失败: ${info.name}`, err)
      }
    }
  }

  /** 卸载插件（从内存移除） */
  unload(pluginId: string): void {
    const instance = this.plugins.get(pluginId)
    if (!instance) return
    if (instance.enabled && typeof instance.module.deactivate === 'function') {
      try {
        instance.module.deactivate(instance.context)
      } catch (err) {
        instance.context.logger.error('插件停用失败', err)
        console.error(`[PluginManager] 插件停用失败: ${instance.info.name}`, err)
      }
    }
    instance.context.logger.info('插件已卸载')
    // 清理该插件注册的所有事件监听器与网关路由
    instance.cleanupEvents()
    pluginGateway.unregister(pluginId)
    this.plugins.delete(pluginId)
    console.log(`[PluginManager] 插件已卸载: ${instance.info.name}`)
  }

  /** 启用插件 */
  enable(pluginId: string): void {
    const instance = this.plugins.get(pluginId)
    if (!instance || instance.enabled) return
    if (typeof instance.module.activate === 'function') {
      try {
        instance.module.activate(instance.context)
      } catch (err) {
        instance.context.logger.error('插件激活失败', err)
        console.error(`[PluginManager] 插件激活失败: ${instance.info.name}`, err)
        return
      }
    }
    instance.context.logger.info('插件已启用')
    instance.enabled = true
    this.disabledIds.delete(pluginId)
    this.saveDisabledList()
  }

  /** 禁用插件 */
  disable(pluginId: string): void {
    const instance = this.plugins.get(pluginId)
    if (!instance || !instance.enabled) return
    if (typeof instance.module.deactivate === 'function') {
      try {
        instance.module.deactivate(instance.context)
      } catch (err) {
        instance.context.logger.error('插件停用失败', err)
        console.error(`[PluginManager] 插件停用失败: ${instance.info.name}`, err)
      }
    }
    instance.context.logger.info('插件已禁用')
    // 清理该插件注册的所有事件监听器与网关路由
    instance.cleanupEvents()
    pluginGateway.unregister(pluginId)
    instance.enabled = false
    this.disabledIds.add(pluginId)
    this.saveDisabledList()
  }

  /** 获取所有插件元信息 */
  list(): PluginMeta[] {
    return Array.from(this.plugins.values()).map((instance) => ({
      id: instance.info.id,
      name: instance.info.name,
      version: instance.info.version,
      description: instance.info.description,
      author: instance.info.author,
      tags: instance.info.tags || [],
      hasView: instance.info.hasView || false,
      enabled: instance.enabled,
      iconPath: this.getIconPath(instance),
      defaultBehavior: instance.info.defaultBehavior
    }))
  }

  async account(pluginId: string, choice?: string) {
    const instance = this.plugins.get(pluginId)
    const hosts = instance?.module.accountHosts
    if (!instance || !hosts?.length) return null
    return resolveAccount(instance.storage, hosts, !!instance.module.accountTab,
      listPages(), webviewManager.listOpenPageViews(), choice)
  }

  openDefault(pluginId: string, openDebug: (id: string) => Promise<void>, workbench = false): Promise<void> | void {
    const instance = this.plugins.get(pluginId)
    const behavior = instance?.info.defaultBehavior
    if (!instance || !behavior) return
    if (behavior.type === 'httpDebug' && !workbench) return openDebug(pluginId)
    const entry = behavior.type === 'httpDebug' ? behavior.workbench : behavior.url
    if (!entry) return
    const config = getSessionApiSettings()
    const baseUrl = entry.startsWith('file://PLUGIN_DIR/')
      ? pathToFileURL(join(instance.dir, entry.slice('file://PLUGIN_DIR/'.length))).toString()
      : entry.replace('PLUGIN_DIR', instance.dir.replace(/\\/g, '/'))
    const separator = baseUrl.includes('?') ? '&' : '?'
    // 统一网关地址（/api/{短插件id}/**），插件页面使用相对路径访问自己的路由
    const serviceUrl = `http://127.0.0.1:${config.port}/api/${pluginId.replace(/^sessionbox\./, '')}`
    const url = baseUrl === 'PLUGIN_SERVICE/' ? serviceUrl + '/' : `${baseUrl}${separator}api=${encodeURIComponent(`http://127.0.0.1:${config.port}`)}&service=${encodeURIComponent(serviceUrl)}&token=${encodeURIComponent(config.token)}`
    return openPluginShell(instance.info, url,
      () => { void openDebug(pluginId).catch(error => instance.context.logger.error('打开 HTTP 调试失败', error)) },
      () => { void this.openPluginLog(pluginId) })
  }

  private getIconPath(instance: PluginInstance): string {
    const iconPath = join(instance.dir, 'icon.png')
    return existsSync(iconPath) ? iconPath : ''
  }

  getViewContent(pluginId: string): string | null {
    const instance = this.plugins.get(pluginId)
    if (!instance || !instance.info.hasView) return null
    const viewPath = join(instance.dir, 'view.js')
    if (!existsSync(viewPath)) return null
    try {
      return readFileSync(viewPath, 'utf-8')
    } catch {
      return null
    }
  }

  getIconBase64(pluginId: string): string | null {
    const instance = this.plugins.get(pluginId)
    if (!instance) return null
    const iconPath = join(instance.dir, 'icon.png')
    if (!existsSync(iconPath)) return null
    try {
      const buffer = readFileSync(iconPath)
      // 图标文件名固定 icon.png，但内容可能是从站点下载的 ico/svg 等（见 favicon-cache.ts 的下载策略），按魔术字节嗅探真实 MIME
      const mime = sniffImageMime(buffer)
      return `data:${mime};base64,${buffer.toString('base64')}`
    } catch {
      return null
    }
  }

  /** 解压后根据 info.json 的 id 确定最终目录，必要时重命名 */
  private resolveFinalDir(extractedDir: string, infoPath: string): string | null {
    const raw = readFileSync(infoPath, 'utf-8')
    const info = JSON.parse(raw)
    if (!info.id) return null

    const finalDir = join(this.pluginsDir, info.id)
    if (extractedDir === finalDir) return finalDir

    // 卸载已存在的同名插件（按目录路径匹配）
    const existing = Array.from(this.plugins.values()).find((p) => p.dir === finalDir)
    if (existing) this.unload(existing.id)

    if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true })
    renameSync(extractedDir, finalDir)
    return finalDir
  }

  /** 从 ZIP 文件导入插件 */
  async importFromZip(): Promise<{ success: boolean; pluginName?: string; error?: string }> {
    const result = await dialog.showOpenDialog({
      title: '选择插件 ZIP 文件',
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
      properties: ['openFile']
    })

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '已取消' }
    }

    const zipPath = result.filePaths[0]
    const zipFileName = basename(zipPath, '.zip')

    try {
      const zip = new AdmZip(zipPath)
      const entries = zip.getEntries()

      // 查找 info.json 所在的目录（插件根目录）
      const infoEntry = entries.find((e) => !e.isDirectory && e.entryName.endsWith('info.json'))
      if (!infoEntry) {
        return { success: false, error: 'ZIP 中未找到 info.json，不是有效的插件包' }
      }

      // 插件目录名：info.json 所在的顶级目录，或 ZIP 文件名
      const relativePath = infoEntry.entryName
      const topDir = relativePath.split('/')[0]
      const pluginDirName = relativePath.includes('/') ? topDir : zipFileName

      // 确保插件目录存在
      if (!existsSync(this.pluginsDir)) {
        mkdirSync(this.pluginsDir, { recursive: true })
      }

      const targetDir = join(this.pluginsDir, pluginDirName)

      // 如果插件已存在，先卸载
      const existingPlugin = Array.from(this.plugins.values()).find((p) => p.dir === targetDir)
      if (existingPlugin) {
        this.unload(existingPlugin.id)
      }

      // 解压到初始目录
      zip.extractAllTo(targetDir, true)

      // 校验解压结果
      const infoPath = join(targetDir, 'info.json')
      const mainPath = join(targetDir, 'main.js')
      if (!existsSync(infoPath) || !existsSync(mainPath)) {
        rmSync(targetDir, { recursive: true, force: true })
        return { success: false, error: '插件缺少 info.json 或 main.js，导入失败' }
      }

      // 使用 info.json 中的 id 作为最终目录名
      const finalDir = this.resolveFinalDir(targetDir, infoPath)
      if (!finalDir) {
        rmSync(targetDir, { recursive: true, force: true })
        return { success: false, error: '插件的 info.json 缺少 id 字段' }
      }

      this.load(finalDir)

      const instance = Array.from(this.plugins.values()).find((p) => p.dir === finalDir)
      if (!instance) {
        return { success: false, error: '插件加载失败' }
      }

      return { success: true, pluginName: instance.info.name }
    } catch (err: any) {
      return { success: false, error: `导入失败: ${err.message}` }
    }
  }

  /** 在系统文件管理器中打开插件目录 */
  openPluginsFolder(): void {
    const dir = this.pluginsDir
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    shell.openPath(dir)
  }

  async openPluginLog(pluginId: string): Promise<{ success: boolean; error?: string }> {
    const instance = this.plugins.get(pluginId)
    if (!instance) return { success: false, error: '插件未找到' }
    try {
      await openLogWindow(instance.info, this.userDataPath)
      return { success: true }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /** 从 URL 下载并安装插件 ZIP */
  async installFromUrl(url: string): Promise<{ success: boolean; pluginName?: string; error?: string }> {
    try {
      const { net } = await import('electron')
      const response = await net.fetch(url)
      if (!response.ok) {
        return { success: false, error: `下载失败: HTTP ${response.status}` }
      }
      const arrayBuffer = await response.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)

      // 确保插件目录存在
      if (!existsSync(this.pluginsDir)) {
        mkdirSync(this.pluginsDir, { recursive: true })
      }

      // 写入临时 ZIP 文件
      const tmpZipPath = join(this.pluginsDir, `_tmp_${Date.now()}.zip`)
      writeFileSync(tmpZipPath, buffer)

      try {
        const zip = new AdmZip(tmpZipPath)
        const entries = zip.getEntries()
        const infoEntry = entries.find((e) => !e.isDirectory && e.entryName.endsWith('info.json'))
        if (!infoEntry) {
          return { success: false, error: 'ZIP 中未找到 info.json，不是有效的插件包' }
        }

        const relativePath = infoEntry.entryName
        const topDir = relativePath.split('/')[0]
        const pluginDirName = relativePath.includes('/') ? topDir : `plugin-${Date.now()}`

        const targetDir = join(this.pluginsDir, pluginDirName)

        // 如果插件已存在，先卸载
        const existingPlugin = Array.from(this.plugins.values()).find((p) => p.dir === targetDir)
        if (existingPlugin) {
          this.unload(existingPlugin.id)
        }

        zip.extractAllTo(targetDir, true)

        const infoPath = join(targetDir, 'info.json')
        const mainPath = join(targetDir, 'main.js')
        if (!existsSync(infoPath) || !existsSync(mainPath)) {
          rmSync(targetDir, { recursive: true, force: true })
          return { success: false, error: '插件缺少 info.json 或 main.js，安装失败' }
        }

        // 使用 info.json 中的 id 作为最终目录名
        const finalDir = this.resolveFinalDir(targetDir, infoPath)
        if (!finalDir) {
          rmSync(targetDir, { recursive: true, force: true })
          return { success: false, error: '插件的 info.json 缺少 id 字段' }
        }

        this.load(finalDir)
        const instance = Array.from(this.plugins.values()).find((p) => p.dir === finalDir)
        if (!instance) {
          return { success: false, error: '插件加载失败' }
        }

        return { success: true, pluginName: instance.info.name }
      } finally {
        // 清理临时 ZIP
        if (existsSync(tmpZipPath)) {
          rmSync(tmpZipPath, { force: true })
        }
      }
    } catch (err: any) {
      return { success: false, error: `安装失败: ${err.message}` }
    }
  }

  /** 卸载插件（从磁盘删除目录） */
  async uninstallPlugin(pluginId: string): Promise<{ success: boolean; error?: string }> {
    const instance = this.plugins.get(pluginId)
    if (!instance) {
      return { success: false, error: '插件未找到' }
    }
    try {
      this.unload(pluginId)
      rmSync(instance.dir, { recursive: true, force: true })
      return { success: true }
    } catch (err: any) {
      return { success: false, error: `卸载失败: ${err.message}` }
    }
  }

  shutdown(): void {
    for (const [id] of this.plugins) {
      this.unload(id)
    }
  }
}

export const pluginManager = new PluginManager()
