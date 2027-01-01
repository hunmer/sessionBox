import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const source = readFileSync(new URL('./userAgents.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})
const api = {}
new Function('exports', 'require', outputText)(api, createRequire(import.meta.url))
const { userAgentPresets, getUserAgentChoice, resolveUserAgent } = api

test('User-Agent 下拉框区分默认、预设、本机常用项及已移除的值', () => {
  const saved = { label: '测试', value: 'Example/1.0' }
  const options = [...userAgentPresets, saved]
  assert.equal(getUserAgentChoice('', options), 'default')
  for (const item of options) {
    assert.equal(getUserAgentChoice(item.value, options), `ua:${item.value}`)
  }
  assert.equal(getUserAgentChoice(saved.value, userAgentPresets), 'custom')
})

test('保存原始 UA，切回默认时清空覆盖值', () => {
  for (const { value } of userAgentPresets) {
    assert.equal(resolveUserAgent(getUserAgentChoice(value, userAgentPresets), ''), value)
  }
  assert.equal(resolveUserAgent('custom', ' Example/1.0 '), 'Example/1.0')
  assert.equal(resolveUserAgent('default', 'Example/1.0'), undefined)
})
