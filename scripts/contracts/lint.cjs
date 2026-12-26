const { isBuiltin } = require('node:module')
const { dirname, isAbsolute, relative, resolve, sep } = require('node:path')

const root = resolve(__dirname, '../..')
const layer = path => relative(root, path).split(sep)[0]

const processImports = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const owner = layer(context.filename)
    function check(node) {
      if (node.importKind === 'type' || node.exportKind === 'type') return
      if (node.specifiers?.length && node.specifiers.every(s => (s.importKind || s.exportKind) === 'type')) return
      const source = node.source ?? node.arguments?.[0] ?? node.moduleReference?.expression
      const id = source?.type === 'TemplateLiteral' && !source.expressions.length
        ? source.quasis[0].value.cooked
        : source?.value
      if (typeof id !== 'string') return

      let target
      if (id.startsWith('@/')) target = layer(resolve(root, 'src', id.slice(2)))
      else if (id.startsWith('.') || isAbsolute(id)) target = layer(resolve(dirname(context.filename), id))

      const crossProcess = ['src', 'electron', 'preload'].includes(target) && target !== owner
      const native = isBuiltin(id) || /^(electron|@electron-toolkit\/preload)(\/|$)/.test(id)
      if (crossProcess || (owner !== 'preload' && native)) {
        context.report({ node: source, message: '{{owner}} 不可直接运行 {{id}}，请用纯类型导入或 IPC。', data: { owner, id } })
      }
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportEqualsDeclaration: check,
      'CallExpression[callee.name="require"]': check
    }
  }
}

const noApiKeyHeader = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const report = node => context.report({ node, message: 'x-api-key 请求头由主进程 ai-proxy 组装。' })
    return {
      'ObjectExpression > Property[key.value=/^x-api-key$/i]': report,
      'AssignmentExpression[left.property.value=/^x-api-key$/i]': report,
      'CallExpression[callee.property.name=/^(set|append)$/][arguments.0.value=/^x-api-key$/i]': report
    }
  }
}

module.exports = [
  {
    name: 'sessionbox/processes',
    files: ['{src,preload,shared}/**/*.{ts,tsx,vue}'],
    ignores: ['**/*.test.ts'],
    plugins: { sessionbox: { rules: { 'process-imports': processImports, 'no-api-key-header': noApiKeyHeader } } },
    rules: { 'sessionbox/process-imports': 'error', 'sessionbox/no-api-key-header': 'error' }
  },
  {
    name: 'sessionbox/typescript',
    files: ['{src,preload,electron,shared}/**/*.{js,jsx,mjs,cjs}'],
    ignores: ['**/*.test.{js,jsx,mjs,cjs}'],
    rules: {
      'no-restricted-syntax': ['error', { selector: 'Program', message: '应用源码使用 TypeScript。' }]
    }
  },
  {
    name: 'sessionbox/stores',
    files: ['src/stores/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'CallExpression[callee.name="defineStore"][arguments.1.type="ObjectExpression"]',
        message: '请用 defineStore(id, setup) 创建组合式 store。'
      }]
    }
  },
  {
    name: 'sessionbox/components',
    files: ['src/**/*.vue'],
    rules: {
      'vue/block-lang': ['error', { script: { lang: 'ts' } }],
      'vue/no-restricted-syntax': ['error', {
        selector: 'VDocumentFragment:has(> VElement[name="script"]):not(:has(VElement[name="script"] > VStartTag > VAttribute[key.name="setup"]))',
        message: '组件逻辑使用 <script setup lang="ts">。'
      }, {
        selector: 'VElement[name="switch"] > VStartTag > VAttribute:matches([key.name="checked"], [key.argument.name=/^(checked|update:checked|onupdate:checked)$/])',
        message: 'Switch 请用 v-model 或 :model-value 和 @update:model-value。'
      }, {
        selector: 'VElement[name="button"] > VStartTag > VAttribute[key.name="class"][value.value=/(^|[\\s:])bg-(brand-accent|\\[#ea5ec1\\])($|[\\s!])/i]',
        message: '品牌粉仅用于装饰，请改用主题按钮颜色。'
      }],
      'vue/no-restricted-class': ['error', '/(^|:)text-(brand-accent|\\[#ea5ec1\\])($|[!/])/i'],
      'no-restricted-syntax': ['error', {
        selector: 'ExpressionStatement > CallExpression[callee.property.name="on"]:matches([callee.object.name="api"], [callee.object.object.name="window"][callee.object.property.name="api"])',
        message: '用 useIpcEvent 自动解绑，或保存 api.on 返回值并在卸载时调用。'
      }]
    }
  },
  {
    name: 'sessionbox/webview',
    files: ['src/**/*.vue'],
    ignores: ['src/components/tabs/WebviewHost.vue'],
    rules: { 'vue/no-restricted-html-elements': ['error', { element: 'webview', message: '由 WebviewHost 统一挂载。' }] }
  }
]
