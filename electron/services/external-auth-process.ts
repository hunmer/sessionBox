import type { ChildProcess } from 'node:child_process'

/** 只等待所启动的登录窗口自然退出，不终止用户进程。 */
export function waitForBrowserExit(child?: ChildProcess, timeoutMs = 2000): Promise<boolean> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolve(false)
    }, timeoutMs)
    child.once('exit', onExit)
  })
}

export function windowsProcessTreeKillArgs(pid: number): string[] {
  return ['/PID', String(pid), '/T', '/F']
}

export function parseWindowsProcessIds(output: string): number[] {
  return [...new Set(output.split(/\r?\n/).map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0))]
}
