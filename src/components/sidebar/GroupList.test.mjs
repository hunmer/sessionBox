import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('分组行悬浮加号在当前分组新建页面且不触发行点击', () => {
  const source = readFileSync(new URL('./GroupList.vue', import.meta.url), 'utf8')
  const actions = source.slice(source.indexOf('function groupActions('), source.indexOf('function pageActions('))
  assert.ok(actions.includes('ft-action-hover'))
  assert.ok(actions.includes('h(Plus,'))
  assert.ok(actions.includes('stopPropagation()'))
  assert.ok(actions.includes("emit('addPage', group.id)"))
  assert.ok(actions.includes('renderMoreMenu(groupDropdownItems(group))'))
})

test('Agent 控制徽标覆盖页面行、多标签列表和未分组标签', () => {
  const source = readFileSync(new URL('./GroupList.vue', import.meta.url), 'utf8')
  assert.ok(source.includes("space.control === 'agent'"))
  assert.ok(source.includes('tabs.some(tab => agentTabIds.value.has(tab.id))'))
  assert.ok(source.includes('agentTabIds.value.has(tab.id) && h(AgentBadge)'))
  assert.ok(source.includes('<AgentBadge v-if="agentTabIds.has(tab.id)"'))
})
