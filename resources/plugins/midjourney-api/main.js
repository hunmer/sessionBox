const { spawn } = require('node:child_process')
const path = require('node:path')
const readline = require('node:readline')

const SERVICE_PORT = 19207

let serviceProcess = null

module.exports = {
  activate(context) {
    const sessionConfig = context.sessionServer.start()
    const serviceDir = path.join(__dirname, 'service')
    // Electron 主进程里 process.execPath 是 electron.exe，ELECTRON_RUN_AS_NODE 使其按 Node 运行
    serviceProcess = spawn(process.execPath, [path.join(serviceDir, 'server.mjs')], {
      cwd: serviceDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        SESSIONBOX_API_URL: `http://127.0.0.1:${sessionConfig.port}`,
        SESSIONBOX_API_TOKEN: sessionConfig.token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    for (const stream of [serviceProcess.stdout, serviceProcess.stderr]) {
      readline.createInterface({ input: stream }).on('line', (line) => context.logger.info(line))
    }
    serviceProcess.on('error', (error) => context.logger.error(`midjourney-api 服务启动失败: ${error.message}`))
    serviceProcess.on('exit', (code) => {
      if (code && code !== 0) context.logger.warn(`midjourney-api 服务退出 code=${code}`)
    })
    // 注册统一网关路由：/api/midjourney-api/** → 本服务（卸载时由 plugin-manager 自动注销）
    context.gateway?.register(SERVICE_PORT)
    context.logger.info(`Midjourney API Bridge 已激活: http://127.0.0.1:${SERVICE_PORT} （网关: http://127.0.0.1:${sessionConfig.port}/api/midjourney-api/）`)
  },
  deactivate(context) {
    if (serviceProcess && !serviceProcess.killed) serviceProcess.kill()
    serviceProcess = null
    // 不调用 context.sessionServer.stop()：bridge 为全局单例，doubao-api/liblib-api 等插件可能仍在使用
    context.logger.info('Midjourney API Bridge 已停用')
  },
}
