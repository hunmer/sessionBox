import { app, dialog } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { executableCandidates } from './browser-executable'

// 使用独立的 user-data-dir。Chrome 自己负责复用同一目录的浏览器进程。
export function chromeLaunchArgs(root: string, containerId: string, url: string): string[] {
  if (!/^[a-zA-Z0-9_-]+$/.test(containerId)) throw new Error('容器 ID 无效')
  const target = URL.parse(url)
  if (!target || (!['https:', 'http:'].includes(target.protocol) && url !== 'about:blank')) {
    throw new Error('Chrome 容器仅支持 HTTP、HTTPS 或空白页')
  }
  return [
    '--user-data-dir=' + join(root, 'container-' + containerId),
    '--profile-directory=Default', '--no-first-run', '--no-default-browser-check', target.href
  ]
}

export function openChromeContainer(containerId: string, url: string): void {
  const title = '无法打开 Chrome 容器'
  const unavailable = () => dialog.showErrorBox(title, '请确认已安装 Google Chrome，且当前用户可以运行它。')
  const root = join(app.getPath('userData'), 'chrome-containers')
  let args: string[]
  try {
    args = chromeLaunchArgs(root, containerId, url)
  } catch (error) {
    dialog.showErrorBox(title, error instanceof Error ? error.message : '链接无效')
    return
  }
  try {
    mkdirSync(root, { recursive: true })
    const candidates = executableCandidates('chrome').filter(path => process.platform === 'linux' || existsSync(path))
    function launch(index: number) {
      const executable = candidates[index]
      if (!executable) return unavailable()
      const child = spawn(executable, args, { detached: true, stdio: 'ignore', shell: false })
      child.once('error', () => launch(index + 1))
      child.unref()
    }
    launch(0)
  } catch {
    unavailable()
  }
}
