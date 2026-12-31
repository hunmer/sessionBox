import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { load } from '../../scripts/contracts/load.mjs'

for (const isPackaged of [false, true]) {
  test(`${isPackaged ? '打包' : '开发'}模式下选择页和指定 Profile 的启动参数`, () => {
    const appPath = '/test/Session Box'
    const app = { isPackaged, getPath: () => '.', getAppPath: () => appPath }
    const bootstrap = load('electron/bootstrap.ts', { electron: { app }, path }, { process: { argv: [] } })
    const handlers = new Map()
    const launches = []
    const ipc = load('electron/ipc/profile.ts', {
      electron: { ipcMain: { handle: (name, fn) => handlers.set(name, fn) } },
      '../bootstrap': bootstrap,
      '../services/profile-registry': { getProfile: id => ({ id }), touchProfile() {} },
      'node:child_process': {
        spawn(exe, args) { launches.push([exe, ...args]); return { unref() {} } },
      },
    })
    ipc.registerProfileIpcHandlers(() => null)
    handlers.get('profile:open-selector')()
    handlers.get('profile:launch')(null, 'work')

    const command = isPackaged ? [process.execPath] : [process.execPath, appPath]
    assert.deepEqual(launches, [
      [...command, '--profile-selector'],
      [...command, '--profile=work'],
    ])
  })
}
