import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from 'vue/compiler-sfc'

test('区域二在管理入口之后列出已启用插件，点击打开对应默认界面', () => {
  const panel = readFileSync(new URL('./RightPanel.vue', import.meta.url), 'utf8')
  const section = panel.slice(panel.indexOf('区域二'), panel.indexOf('区域三'))
  assert.ok(section.indexOf('<PluginActionList') > section.indexOf('<PluginMiniPopover'))
  const source = readFileSync(new URL('./PluginActionList.vue', import.meta.url), 'utf8')
  const { template, scriptSetup } = parse(source).descriptor
  assert.match(template.content, /v-for="plugin in pluginStore.enabledPlugins"/)
  assert.match(template.content, /:disabled="!plugin.defaultBehavior"/)
  assert.match(template.content, /@click="openDefault\(plugin.id\)"/)
  assert.match(scriptSetup.content, /window\.api\.plugin\.openDefault\(pluginId\)/)
})
