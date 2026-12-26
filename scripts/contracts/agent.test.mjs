import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './load.mjs'

const tools = load('src/lib/agent/tools.ts')
const categories = ['list_categories', {}]
const list = ['list_tools_by_category', { category: 'tab' }]
const detail = ['get_tool_detail', { tool_name: 'switch_tab' }]
const run = ['execute_tool', { ...detail[1], args: { tabId: 'a' } }]

test('模型只看见发现工具，分类与清单不提前披露 schema，禁用项无详情', () => {
  assert.deepEqual(tools.createToolDiscoveryTools().map(t => t.name), tools.DISCOVERY_TOOL_NAMES)
  for (const category of tools.buildCategoryListResponse().data.categories) {
    assert.ok(!('tools' in category))
    const items = tools.buildToolListResponse(category.name).data.tools
    for (const item of items) {
      assert.ok(!('input_schema' in item))
      const info = tools.buildToolDetailResponse(item.name).data
      assert.equal(info.category, category.name, item.name)
      assert.ok(info.input_schema, item.name)
      assert.deepEqual(tools.buildToolDetailResponse(item.name, []).data, {})
    }
  }
})

// 每个子数组模拟供应商的一轮 SSE 响应，同轮请求看不到彼此的结果。
function fixture() {
  const switches = []
  const logs = []
  const requests = []
  const events = []
  const replies = []
  const key = 'test-key-sentinel'
  const { proxyChatCompletions } = load('electron/services/ai-proxy.ts', {
    '../../src/lib/agent/tools': tools,
    './store': { getAIProvider: () => ({ apiBase: 'https://example.test', apiKey: key }) },
    './webview-manager': { webviewManager: { switchView: id => switches.push(id) } },
  }, {
    console: { log: line => logs.push(line) },
    fetch: async (_, { headers, body }) => {
      requests.push([headers['x-api-key'], body])
      const calls = replies.shift() ?? []
      const events = calls.flatMap(([name, args], index) => [
        { type: 'content_block_start', index, content_block: { type: 'tool_use', id: String(index), name } },
        { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
        { type: 'content_block_stop', index },
      ])
      events.push({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' } })
      return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n').join(''))
    },
  })
  async function chat(rounds, enabledToolNames = ['switch_tab']) {
    replies.push(...rounds)
    const win = { isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } }
    await proxyChatCompletions(win, {
      _requestId: 'id', messages: [], tools: tools.createToolDiscoveryTools(), enabledToolNames,
    })
    assert.equal(events.at(-1)[0], 'on:chat:done')
    assert.ok(requests.every(([header, body]) => header === key && !body.includes(key)))
    assert.ok(!JSON.stringify(events).includes(key))
  }
  return { chat, switches, logs, events }
}

test('拒绝直接调用、跳步、同轮猜测、跨请求复用和未启用的工具', async () => {
  const { chat, switches } = fixture()
  await chat([[['switch_tab', run[1].args]], [run], [detail], [run]])
  await chat([[list], [detail], [run]])
  await chat([[categories, list, detail, run]])
  await chat([[categories], [list], [detail, run]])
  await chat([[run]])
  await chat([[categories], [list], [detail], [run]], [])
  assert.deepEqual(switches, [])
})

test('按次序披露后才切换标签，日志不打印工具参数和返回值', async () => {
  const { chat, switches, logs } = fixture()
  await chat([[categories], [list], [detail], [run]])
  assert.deepEqual(switches, ['a'])
  assert.ok(!logs.some(line => line.includes('"tabId":"a"')))
})

test('执行时按已披露的 schema 检查必填项，错误可在后续轮次纠正', async () => {
  const { chat, switches, events } = fixture()
  await chat([[categories], [list], [detail], [['execute_tool', detail[1]]], [run]])
  const results = events.filter(([channel]) => channel === 'on:chat:tool-result').map(([, event]) => event.result)
  assert.match(results.at(-2).error, /tabId/)
  assert.equal(results.at(-1).data.result.success, true)
  assert.deepEqual(switches, ['a'])
})
