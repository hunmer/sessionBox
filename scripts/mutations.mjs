import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tasks = {
  ipc: ['--test', '--test-reporter=tap', 'scripts/contracts/ipc.test.mjs'],
  domain: ['--test', '--test-reporter=tap', 'scripts/contracts/domain.test.mjs'],
  motion: ['--test', '--test-reporter=tap', 'scripts/contracts/motion.test.mjs'],
  startup: ['--test', '--test-reporter=tap', 'scripts/contracts/startup.test.mjs'],
  agent: ['--test', '--test-reporter=tap', 'scripts/contracts/agent.test.mjs'],
  features: ['--test', '--test-reporter=tap', 'scripts/contracts/features.test.mjs'],
  models: [fileURLToPath(import.meta.resolve('typescript/bin/tsc')), '-p', 'scripts/contracts', '--pretty', 'false'],
}
const cases = [
  ['ipc', '漏注册', 'electron/ipc/index.ts', '  registerWorkspaceIpc()', ''],
  ['ipc', '泄露事件对象', 'preload/index.ts', '=> callback(...args)', '=> callback(_e, ...args)'],
  ['ipc', '安装失败未解绑', 'preload/namespaces/extension.ts',
    "ipcRenderer.removeListener('extension:download-progress', listener)", ''],
  ['domain', '容器错用分组', 'electron/services/webview-manager.ts',
    'containerOverride || page?.containerId', 'containerOverride || page?.groupId'],
  ['domain', '覆盖旧作用域', 'src/lib/chat-db.ts', 'if (!session.scope)', 'if (true)'],
  ['domain', '跨作用域共用 Store', 'src/stores/chat.ts', '`chat-${scope}`', "'chat'"],
  ['motion', '关闭防重失效', 'src/stores/tab.ts', 'if (closingInFlight.has(tabId)) return', ''],
  ['motion', '按钮按压跳变', 'src/components/ui/button/index.ts', 'transform,scale,opacity', 'transform,opacity'],
  ['startup', '忽略关闭偏好', 'electron/main.ts', 'if (shouldMinimize)', 'if (true)'],
  ['startup', '重复实例仍启动', 'electron/main.ts', 'if (!gotTheLock)', 'if (false)'],
  ['agent', '模型跳过披露', 'electron/services/ai-proxy.ts', 'discovery.check(tc)', 'undefined'],
  ['features', '未恢复中断状态', 'electron/services/system-downloads.ts', " || t.status === 'paused'", ''],
  ['features', '丢失系统下载', 'src/stores/download.ts', '...systemTasks.value', ''],
  ['features', '过滤丢失父链', 'src/components/ui/folder-tree/types.ts', 'hit || children.length', 'hit'],
  ['features', '同名偏好未覆盖', 'electron/ipc/site-data.ts', 'result.set(name, value)', 'if (!result.has(name)) result.set(name, value)'],
  ['models', '桥接丢失可选字段', 'preload/namespaces/tab.ts', 'Promise<Tab[]>', "Promise<Omit<Tab, 'originUrl'>[]>"],
]

// 仅在独立子进程内替换一个文件的读取结果。测试按 URL 读取字符串，tsc 按路径读取 Buffer。
function inject([, , file, before, after]) {
  const target = resolve(root, file)
  const read = fs.readFileSync
  fs.readFileSync = (path, options) => {
    const data = read(path, options)
    const name = path instanceof URL ? fileURLToPath(path) : path
    if (typeof name !== 'string' || resolve(name) !== target) return data
    const changed = data.toString().replace(before, after)
    return Buffer.isBuffer(data) ? Buffer.from(changed) : changed
  }
  syncBuiltinESMExports()
}

function run(task, index) {
  const preload = index === undefined ? [] : ['--import', `${import.meta.url}?case=${index}`]
  const result = spawnSync(process.execPath, [...preload, ...tasks[task]], { cwd: root, encoding: 'utf8' })
  if (result.error) throw result.error
  return { status: result.status, log: result.stdout + result.stderr }
}

function audit() {
  for (const task of Object.keys(tasks)) {
    const { status, log } = run(task)
    if (status !== 0 || (task !== 'models' && !/^# pass [1-9]/m.test(log))) {
      throw new Error(`${task} 基线失败\n${log}`)
    }
    console.log(`基线通过  ${task}`)
  }
  let detected = 0
  for (const [index, [task, label, file, before]] of cases.entries()) {
    const source = fs.readFileSync(resolve(root, file), 'utf8')
    if (source.split(before).length !== 2) {
      console.error(`定位失败  ${label}  ${file} 中应恰有一处 ${before}`)
      continue
    }
    const line = source.slice(0, source.indexOf(before)).split('\n').length
    const { status, log } = run(task, index)
    const reason = task === 'models'
      ? log.match(/.*models\.ts\(.*error TS2344:.*/)?.[0]
      : log.includes('ERR_ASSERTION') && log.match(/^not ok \d+ - (.+)/m)?.[1]
    if (status !== 0 && reason) {
      console.log(`检出  ${label}  ${file}:${line}  ${reason}`)
      detected++
    } else {
      console.error(`未检出或异常  ${label}  ${file}:${line}\n${log}`)
    }
  }
  console.log(`变异检出 ${detected}/${cases.length}`)
  if (detected !== cases.length) process.exitCode = 1
}

const index = new URL(import.meta.url).searchParams.get('case')
if (index === null) audit()
else inject(cases[Number(index)])
