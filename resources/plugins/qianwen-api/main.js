const path = require('node:path')
const fs = require('node:fs')
const asgiPlugin = require('../_shared/asgi.cjs')

const cwd = path.join(__dirname, 'service')
const bundledPython = 'G:/doubao2api-1/.venv/Scripts/python.exe'
const python = process.env.QIANWEN_PYTHON || process.env.DOUBAO_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : 'python')

module.exports = asgiPlugin({
  hosts: ['qianwen.com'],
  cwd, python, app: 'qianwen_server:app',
})
