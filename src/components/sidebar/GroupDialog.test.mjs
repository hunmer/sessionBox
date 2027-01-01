import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const dialog = readFileSync(new URL('./GroupDialog.vue', import.meta.url), 'utf8')
const input = readFileSync(new URL('../ui/command/CommandInput.vue', import.meta.url), 'utf8')

test('分组名称支持搜索预设、选中回填和自定义输入', () => {
  assert.ok(dialog.includes('<CommandInput') && dialog.includes('v-model="name"'))
  assert.ok(dialog.includes('v-for="preset in PRESET_GROUPS"'))
  assert.ok(dialog.includes('@select="applyPreset(preset)"'))
  assert.ok(dialog.includes('preserve-input'))
  assert.ok(input.includes(':model-value="props.preserveInput ? props.modelValue : filterState.search"'))
})

test('每个预设都有图标和可手动选择的颜色，选择后回填三个字段', () => {
  const presets = [...dialog.matchAll(/\{ name: '([^']+)', icon: '([^']+)', color: '(#[0-9a-f]{6})' \}/g)]
  assert.equal(presets.length, 12)
  const palette = dialog.match(/const PRESET_COLORS = \[([^\]]+)\]/)[1]
  for (const [, name, , color] of presets) {
    assert.ok(palette.includes(color), name)
  }
  for (const field of ['name', 'icon', 'color']) {
    assert.ok(dialog.includes(`${field}.value = preset.${field}`))
  }
})
