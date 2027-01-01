const path = require('node:path')
const fs = require('node:fs')
const asgiPlugin = require('../_shared/asgi.cjs')

const cwd = path.join(__dirname, 'service')
const bundledPython = 'G:/doubao2api-1/.venv/Scripts/python.exe'
const python = process.env.DOUBAO_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : 'python')

module.exports = asgiPlugin({
  hosts: ['doubao.com'],
  cwd, python, app: 'doubao2api.unified_server:create_app',
  env: { PYTHONPATH: cwd, DOUBAO_HEADLESS: 'auto', DOUBAO_SESSIONBOX_TAB: 'true' },
})
