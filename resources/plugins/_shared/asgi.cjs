const { dynamicFields, messages, info, text, bool, prompt } = require('./http-forms.cjs')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { join } = require('node:path')

// 部分接口直接读取 Request，FastAPI 无法从函数签名推断字段。
const file = { type: 'file', name: 'file', required: true, description: '上传文件' }
const manual = {
  'POST /v1/sessionbox/page': info('切换账号', text('page_id', '页面 ID', { required: true })),
  'POST /v1/images/upload': info('上传图片', file),
  'POST /v1/files': info('上传文件', file),
  'POST /v1/chat/completions/with-file': info('文件对话', text('file_id', '文件 ID', { required: true }), prompt),
  'POST /v1/video/generations': info('生成视频', prompt, text('ratio', '宽高比'), text('ref_image_url', '参考图 URL')),
  'POST /v1/audio/generations': info('生成音频', prompt, text('lyric', '歌词'), text('genre', '风格')),
  'POST /admin/api/cookies/import': info('导入 Cookie', text('cookies', 'Cookie', { required: true })),
  'POST /admin/api/browser/mode': info('浏览器模式', bool('headless', '无头模式', false)),
  'POST /auth/eval': info('执行脚本', text('js', '脚本', { required: true }))
}

// Python 只执行业务函数。每个请求一个 ID，支持并发请求与 SSE 分块响应。
module.exports = function asgiPlugin({ cwd, app, python, env, hosts }) {
  let worker
  return {
    accountHosts: hosts,
    activate(context) {
      const { port, token } = context.sessionServer.start()
      const prefix = '/api/' + context.plugin.id.replace(/^sessionbox\./, '')
      const child = worker = spawn(python, ['-u', join(__dirname, 'asgi.py'), app], {
        cwd, windowsHide: true,
        env: { ...process.env, ...env, SESSIONBOX_API_URL: 'http://127.0.0.1:' + port, SESSIONBOX_API_TOKEN: token }
      })
      const pending = new Map()
      let sequence = 0
      const write = message => child.stdin.write(JSON.stringify(message) + '\n')
      async function handle(req, res) {
        const id = ++sequence
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        if (child !== worker || res.destroyed) return res.writeHead(503).end()
        pending.set(id, res)
        res.once('close', () => {
          if (pending.delete(id) && child === worker) write({ id, cancel: true })
        })
        write({ id, prefix, port, method: req.method, url: req.url,
          headers: Object.entries(req.headers).map(([key, value]) => [key, String(value)]),
          body: Buffer.concat(chunks).toString('base64') })
      }
      function close() {
        for (const res of pending.values()) {
          if (!res.headersSent) res.writeHead(502)
          res.end()
        }
        pending.clear()
        if (worker !== child) return
        worker = null
        context.http.stop()
        context.sessionServer.stop()
      }
      child.once('error', error => { context.logger.error(error.message); close() })
      child.once('exit', code => {
        if (worker === child) context.logger.warn('Python 工作进程退出 code=' + code)
        close()
      })
      child.stdin.on('error', () => child.kill())
      createInterface({ input: child.stderr }).on('line', line => context.logger.info(line))
      createInterface({ input: child.stdout }).on('line', line => {
        if (worker !== child) return
        try {
          const msg = JSON.parse(line)
          if (msg.routes) {
            context.http.mount(() => Object.fromEntries(Object.entries(msg.routes).map(([key, schema]) => {
              const { description, params } = manual[key] || schema
              const fields = params.map(field => field.name === 'messages' ? messages : field)
              if (env?.DOUBAO_HEADLESS) fields.push(text('Authorization', 'Bearer 令牌（如已配置）', { in: 'header' }))
              return [key.replace(/\{(\w+)\}/g, ':$1'), { handler: handle, description, params: dynamicFields(key, fields, hosts) }]
            })))
            return
          }
          const res = pending.get(msg.id)
          if (!res) return
          if (msg.status) res.writeHead(msg.status, msg.headers.flat())
          if (msg.data) res.write(Buffer.from(msg.data, 'base64'))
          if (msg.end || msg.error) {
            pending.delete(msg.id)
            if (msg.error && !res.headersSent) res.writeHead(502)
            res.end()
          }
        } catch {
          context.logger.error('Python 路由通信失败')
          child.kill()
        }
      })
    },
    deactivate() {
      worker?.kill()
      worker = null
    }
  }
}
