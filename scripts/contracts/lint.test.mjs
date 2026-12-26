import assert from 'node:assert/strict'
import test from 'node:test'
import { ESLint } from 'eslint'
import config from '../../eslint.config.js'

// 复用项目解析器和插件，单独运行架构规则。
const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: config.map(({ rules, ...entry }) =>
    entry.name?.startsWith('sessionbox/') ? { ...entry, rules } : entry
  )
})

async function check(code, rule, filePath = 'src/Example.vue') {
  const [result] = await eslint.lintText(code, { filePath })
  assert.deepEqual(result.messages.map(m => m.ruleId), rule ? [rule] : [], code)
}

test('Switch 使用 modelValue，原生复选框可用 checked', async () => {
  for (const attr of ['checked', ':checked="on"', '@update:checked="f"', 'v-model:checked="on"',
    'v-bind:checked="on"', 'v-on:update:Checked="f"', ':onUpdate:checked="f"']) {
    await check(`<template><Switch ${attr} /></template>`, 'vue/no-restricted-syntax')
  }
  for (const attr of ['v-model="on"', 'v-model:model-value="on"', ':model-value="on" @update:model-value="f"',
    ':modelValue="on" @update:modelValue="f"']) {
    await check(`<template><Switch ${attr} /></template>`)
  }
  await check('<template><input type="checkbox" :checked="on" /></template>')
})

test('应用源码使用 TypeScript，Vue 组件逻辑使用 script setup', async () => {
  await check('<script setup>const x = 1</script>', 'vue/block-lang')
  await check('<script lang="ts">export default {}</script>', 'vue/no-restricted-syntax')
  await check('<script lang="ts">export type Id = string</script><script setup lang="ts">const x = 1</script>')
  await check('export const n = 1', 'no-restricted-syntax', 'electron/services/example.js')
  await check('export const n = 1', null, 'electron/services/example.test.mjs')
})

test('仅 WebviewHost 可创建 webview 标签', async () => {
  const code = '<template><webview src="about:blank" /></template>'
  await check(code, 'vue/no-restricted-html-elements')
  await check(code, null, 'src/components/tabs/WebviewHost.vue')
})

test('品牌粉只作装饰，不作文字或按钮背景色', async () => {
  await check('<template><span class="hover:text-brand-accent" /></template>', 'vue/no-restricted-class')
  await check('<template><button class="bg-[#EA5EC1]" /></template>', 'vue/no-restricted-syntax')
  await check('<template><span class="bg-brand-accent text-foreground" /></template>')
})

test('Vue 组件不能直接丢弃 IPC 解绑回调', async () => {
  const script = code => `<script setup lang="ts">${code}</script>`
  await check(script('window.api.on(event, cb)'), 'no-restricted-syntax')
  await check(script('api.on(event, cb)'), 'no-restricted-syntax')
  await check(script('const off = window.api.on(event, cb); onUnmounted(off)'))
  await check(script('useIpcEvent(event, cb)'))
})

test('Pinia 使用组合式 store', async () => {
  await check("defineStore('x', {state: () => ({})})", 'no-restricted-syntax', 'src/stores/x.ts')
  await check("defineStore('x', () => ({}))", null, 'src/stores/x.ts')
})

test('x-api-key 请求头由主进程组装', async () => {
  await check("const headers = { 'x-api-key': key }", 'sessionbox/no-api-key-header', 'src/lib/agent/stream.ts')
  await check("headers.set('X-API-Key', key)", 'sessionbox/no-api-key-header', 'preload/index.ts')
  await check("headers['x-api-key'] = key", 'sessionbox/no-api-key-header', 'src/stores/example.ts')
  await check("const headers = { 'x-api-key': key }", null, 'electron/services/ai-proxy.ts')
  await check("const data = { apiKey: input.value }", null, 'src/view.ts')
})

test('共享模型不依赖进程运行时代码', async () => {
  for (const id of ['../src/main', '@/lib/db', '../preload', '../electron/main', 'electron', 'node:fs']) {
    await check(`import '${id}'`, 'sessionbox/process-imports', 'shared/models.ts')
  }
  await check("import type { T } from '../src/types'", null, 'shared/models.ts')
  await check("import { T } from '../shared/models'", null, 'src/view.ts')
})

test('渲染和预加载脚本禁止跨层导入运行时代码，允许纯类型引用', async () => {
  for (const code of [
    "import { ipcRenderer } from 'electron'",
    "export { default } from '../preload'",
    "import('../electron/main')",
    "import(`electron/renderer`)",
    "import fs = require('fs')",
    "require('fs/promises')",
    "import net from 'node:net'"
  ]) await check(code, 'sessionbox/process-imports', 'src/view.ts')
  await check("import { app } from '../electron/main'", 'sessionbox/process-imports', 'preload/index.ts')
  await check("import { type X } from '../preload/index'", null, 'src/view.ts')
  await check("import type { X } from 'electron'", null, 'src/view.ts')
  await check("import { ipcRenderer } from 'electron'", null, 'preload/index.ts')
  await check("import { app } from 'electron'", null, 'electron/main.ts')
})

test('扫描应用源码的架构约束', async t => {
  const results = await eslint.lintFiles(['{src,preload,electron,shared}/**/*.{ts,tsx,vue,js,jsx,mjs,cjs}'])
  t.diagnostic(`扫描 ${results.length} 个文件`)
  const failures = results.filter(r => r.errorCount)
  if (failures.length) assert.fail((await eslint.loadFormatter('stylish')).format(failures))
})
