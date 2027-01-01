const { spawn } = require('node:child_process')
const path = require('node:path')
const readline = require('node:readline')

let service
module.exports = {
  activate(context) {
    const { port } = context.sessionServer.start()
    const cwd = path.join(__dirname, 'service')
    service = spawn(process.execPath, [path.join(cwd, 'server.mjs')], {
      cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SESSIONBOX_GATEWAY_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    for (const input of [service.stdout, service.stderr]) {
      readline.createInterface({ input }).on('line', line => context.logger.info(line))
    }
    service.on('error', error => context.logger.error('douyin-creator-api 启动失败 '+error.code))
    service.on('exit', code => {
      if (code) context.logger.warn('douyin-creator-api 退出 '+code)
    })
    context.gateway?.register(19208)
  },
  deactivate() {
    service?.kill()
    service = null
  },
}
