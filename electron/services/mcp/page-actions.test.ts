import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { actionSchema, clearPointer, runAction, snapshot } from './page-actions.ts'
import * as actions from './page-actions.ts'

function browser() {
  const rect = { left: 20, top: 10, right: 120, bottom: 50, width: 100, height: 40 }
  const button = {
    localName: 'button', textContent: '继续', isConnected: true, nodeType: 1,
    checkVisibility: () => true, getClientRects: () => [rect], getBoundingClientRect: () => rect,
    contains: (node: unknown) => node === button,
    getAttribute: () => null, matches: (selector: string) => selector.includes('button')
  }
  const input = {
    ...button, localName: 'input', type: 'text', placeholder: '昵称', textContent: '', value: 'private',
    contains: (node: unknown) => node === input, matches: (selector: string) => selector.includes('input'),
    focus: () => { document.activeElement = input }, select: () => {}
  }
  const nodes = [{ nodeType: 3, textContent: '你好', parentElement: { ...button, closest: () => null } }, button, input]
  const calls: any[] = []
  let attached = false
  const element = () => ({
    style: {}, append: () => {}, attachShadow: () => ({ append: () => {} }), animate: () => ({ cancel: () => {} }),
    remove: () => {}, setAttribute: () => {}, isConnected: true
  })
  const document = {
    body: {}, documentElement: element(), activeElement: null as any, hit: button as any,
    scrollingElement: { scrollBy: ({top}: {top: number}) => calls.push({ params: {deltaY:top} }) },
    createElement: element, elementFromPoint: () => document.hit,
    createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] } }
  }
  const world = { document, devicePixelRatio: 1, innerWidth: 800, innerHeight: 600, NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 } }
  const wc = {
    isDestroyed: () => false,
    async executeJavaScriptInIsolatedWorld(id: number, [{ code }]: { code: string }[]) {
      assert.ok(id > 999)
      return runInNewContext(code, world)
    },
    sendInputEvent: (params: unknown) => calls.push({ method: 'sendInputEvent', params }),
    insertText: async (text: string) => { calls.push({ method: 'insertText', params: { text } }) },
    debugger: {
      isAttached: () => attached, attach: () => { attached = true }, detach: () => { attached = false },
      sendCommand: async (method: string, params: unknown) => { calls.push({ method, params }) }
    }
  }
  return { wc: wc as unknown as Electron.WebContents, button, input, document, world, calls }
}

const allowed = () => {}
const refs = (text: string) => text.match(/@[\w.-]+/g) ?? []

test('表单动作要求匹配的目标与值，文件必须使用引用', () => {
  for (const op of ['file', 'select', 'check']) {
    assert.equal(actionSchema.safeParse({ op, ref: '@1.0', text: op === 'check' ? 'false' : 'value' }).success, true)
    assert.equal(actionSchema.safeParse({ op, ref: '@1.0' }).success, false)
  }
  assert.equal(actionSchema.safeParse({ op: 'check', ref: '@1.0', text: 'maybe' }).success, false)
  assert.equal(actionSchema.safeParse({ op: 'file', x: 23, y: 42, text: '/file' }).success, false)
})

test('跨快照重定位密码框，不保存输入内容，多个候选不误点', async () => {
  const { wc, input, document, calls } = browser()
  const { resolveTarget } = actions
  const nodes = [input]
  input.type = 'password'
  Object.assign(input, { scrollIntoView() {} })
  Object.assign(document, { querySelectorAll: () => nodes })
  document.hit = input
  const [ref] = refs(await snapshot(wc)).slice(1)
  const targets: any[] = []
  await runAction(wc, { op: 'fill', ref, text: 'never_save' }, allowed, 1, undefined, 'native', t => targets.push(t))
  assert.equal(targets[0].field.type, 'password')
  assert.equal(targets[0].field.label, '昵称')
  assert.doesNotMatch(JSON.stringify(targets), /private|never_save|@1\./)
  assert.equal(calls.at(-1).method, 'insertText')
  await snapshot(wc)
  const next = await resolveTarget(wc, targets[0].locator, allowed)
  assert.ok(next && next !== ref)
  nodes.push({ ...input })
  assert.equal(await resolveTarget(wc, targets[0].locator, allowed), null)
  await assert.rejects(resolveTarget(wc, targets[0].locator, () => { throw Error('cancel') }), /cancel/)
})

test('同名控件默认不误点，允许保存的结构路径和显式索引消歧，标签内的输入不作为文字', async () => {
  const { wc, button, document, world } = browser()
  const labels = [0, 1].map(i => ({
    ...button, localName: 'label', innerText: '定时发布', scrollIntoView() {},
    matches: (css: string) => css === 'label:nth-of-type(' + (i + 1) + ')',
    querySelector: (css: string) => css.includes('input') ? { value: 'private' } : null
  }))
  Object.assign(document, { querySelectorAll: () => labels })
  const locator = { text: '定时发布' }
  const el = (ref: string | null) => (world as any).__sessionBoxRefs?.get(ref)?.deref()
  assert.equal(await actions.resolveTarget(wc, locator, allowed), null)
  assert.equal(el(await actions.resolveTarget(wc, { ...locator, index: -1 }, allowed)), labels[1])
  assert.equal(el(await actions.resolveTarget(wc, { ...locator, tag: 'label', css: 'label:nth-of-type(1)' }, allowed)), labels[0])
})

test('弹窗按钮禁用时不能点击文字子节点，启用后命中按钮本身', async () => {
  const { wc, document, button, world } = browser()
  const control = { ...button, disabled: true, innerText: '完成', scrollIntoView() {} }
  const span = { ...button, localName: 'span', innerText: '完成', closest: () => control, scrollIntoView() {} }
  Object.assign(document, { querySelectorAll: () => [control, span] })
  const locator = { text: '完成', index: -1 }
  assert.equal(await actions.resolveTarget(wc, locator, allowed), null)
  control.disabled = false
  const ref = await actions.resolveTarget(wc, locator, allowed)
  assert.equal((world as any).__sessionBoxRefs.get(ref)?.deref(), control)
})

test('隐藏文件框可从快照选择，文件路径只传入原生调试接口', async () => {
  const { wc, input, calls, document } = browser()
  input.type = 'file'
  Object.assign(input, { accept: 'video/*', getBoundingClientRect: () => ({ width: 0, height: 0 }) })
  Object.assign(document, { querySelector: () => input })
  const content = await snapshot(wc)
  assert.match(content, /file .*video\/\*/)
  assert.doesNotMatch(content, /private/)
  const path = import.meta.filename
  const execute = wc.executeJavaScriptInIsolatedWorld.bind(wc)
  wc.executeJavaScriptInIsolatedWorld = (id, sources) => {
    assert.ok(!sources[0].code.includes(path))
    return execute(id, sources)
  }
  wc.debugger.attach()
  wc.debugger.sendCommand = async (method, params) => {
    calls.push({ method, params })
    return method === 'DOM.getDocument' ? { root: { nodeId: 1 } } : { nodeId: 2 }
  }
  const fields: any[] = []
  await runAction(wc, { op: 'file', ref: refs(content)[1], text: path }, allowed, 1, undefined, 'native', t => fields.push(t))
  assert.equal(fields[0].field.type, 'file')
  assert.equal(fields[0].field.accept, 'video/*')
  assert.ok(!JSON.stringify(fields).includes(path))
  assert.equal(calls.at(-1).method, 'DOM.setFileInputFiles')
  assert.deepEqual(calls.at(-1).params.files, [path])
  assert.equal(wc.debugger.isAttached(), true)
})

test('日期、下拉选项触发原生事件，复选框相同目标值不重复切换', async () => {
  const { wc, input, document, world, calls } = browser()
  const events: string[] = []
  Object.assign(input, { dispatchEvent(e: Event) { events.push(e.type) } })
  Object.assign(world, { Event })
  document.hit = input
  const fields: any[] = []
  const capture = (t: any) => fields.push(t.field)
  input.type = 'date'
  await runAction(wc, { op: 'fill', x: 30, y: 40, text: '2030-01-03' }, allowed, 1, undefined, 'native', capture)
  assert.equal(input.value, '2030-01-03')
  Object.assign(input, { localName: 'select', type: 'select-one', options: [{ label: '上海', value: 'sh' }] })
  await runAction(wc, { op: 'select', x: 30, y: 40, text: 'sh' }, allowed, 1, undefined, 'native', capture)
  assert.equal(input.value, 'sh')
  assert.deepEqual(events, ['input', 'change', 'input', 'change'])
  assert.equal(fields[1].options[0].value, 'sh')
  Object.assign(input, { localName: 'input', type: 'checkbox', checked: true })
  await runAction(wc, { op: 'check', x: 30, y: 40, text: 'true' }, allowed, 1, undefined, 'native', capture)
  assert.ok(!calls.some(c => c.params.type === 'mouseDown'))
  await runAction(wc, { op: 'click', x: 30, y: 40 }, allowed, 1, undefined, 'native', capture)
  assert.deepEqual(fields.map(f => f.type), ['date', 'select', 'checkbox', 'checkbox'])
})

test('可见页默认沿曲线移动，最终点击坐标按缩放换算，关闭后直接移动', async () => {
  const { wc, document, calls, world } = browser()
  Object.assign(document, { visibilityState: 'visible' })
  world.devicePixelRatio = 2.5
  await runAction(wc, { op: 'click', x: 100, y: 300 }, allowed, 2)
  const path = calls.map(c => c.params)
  assert.ok(path.length > 5)
  assert.ok(path.slice(0, -2).every(p => p.type === 'mouseMove'))
  assert.ok(path.some(p => p.y !== 375), '曲线应偏离两点连线')
  assert.deepEqual(path.slice(-3).map(p => [p.type, p.x, p.y]), [
    ['mouseMove', 125, 375], ['mouseDown', 125, 375], ['mouseUp', 125, 375]
  ])
  calls.length = 0
  await runAction(wc, { op: 'click', x: 40, y: 20 }, allowed, 2, { humanize: false, cursorSpeed: 1, idleMotion: false })
  assert.deepEqual(calls.map(c => c.params.type), ['mouseMove', 'mouseDown', 'mouseUp'])
})

test('为 CDP 按下准备轨迹时不额外发送原生按下和释放', async () => {
  const { wc, calls } = browser()
  const cursor = { humanize: true, cursorSpeed: 2, idleMotion: false }
  await runAction(wc, { op: 'click', x: 100, y: 80 }, allowed, 1, cursor, 'prepare')
  assert.ok(calls.length > 2)
  assert.ok(calls.every(c => c.params.type === 'mouseMove'))
  assert.deepEqual(calls.at(-1).params, { type: 'mouseMove', x: 100, y: 80 })
})

test('点击前的最终业务校验若拒绝，不发送任何按下或释放', async () => {
  const { wc, calls } = browser()
  await assert.rejects(runAction(wc, { op: 'click', x: 80, y: 300 }, allowed, 1, undefined, async () => {
    assert.equal(calls.at(-1).params.type, 'mouseMove')
    throw new Error('发布时间已变化')
  }), /发布时间已变化/)
  assert.deepEqual(calls.map(c => c.params.type), ['mouseMove'])
})

test('轨迹中段用户接手，余下移动和按键均中断', async () => {
  const { wc, document, calls } = browser()
  Object.assign(document, { visibilityState: 'visible' })
  await assert.rejects(runAction(wc, { op: 'click', x: 60, y: 80 }, () => {
    if (calls.length >= 3) throw new Error('takeover')
  }), /takeover/)
  assert.deepEqual(calls.map(c => c.params.type), ['mouseMove', 'mouseMove', 'mouseMove'])
})

test('snapshot is bounded, omits form values, and invalidates old element refs', async () => {
  const { wc, button, calls } = browser()
  const text = await snapshot(wc)
  assert.match(text, /你好/)
  assert.match(text, /继续/)
  assert.match(text, /昵称/)
  assert.doesNotMatch(text, /private/)
  assert.equal(refs(text).length, 2)
  assert.ok((await snapshot(wc, 12)).length <= 12)
  const [ref] = refs(await snapshot(wc))
  await assert.rejects(runAction(wc, { op: 'click', ref: refs(text)[0] }, allowed))
  button.isConnected = false
  await assert.rejects(runAction(wc, { op: 'click', ref }, allowed))
  assert.equal(calls.length, 0)
})

test('click checks hit target, renders a non-interactive pointer and sends real CSS coordinates', async () => {
  const { wc, document, input, button, world, calls } = browser()
  const [ref] = refs(await snapshot(wc))
  document.hit = input
  await assert.rejects(runAction(wc, { op: 'click', ref }, allowed))
  assert.equal(calls.length, 0)
  document.hit = button
  await runAction(wc, { op: 'click', ref, label: '");globalThis.injected=true;//' }, allowed)
  assert.equal('injected' in world, false)
  assert.deepEqual(calls.map(({ params }) => [params.type, params.x, params.y]), [
    ['mouseMove', 70, 30], ['mouseDown', 70, 30], ['mouseUp', 70, 30]
  ])
  assert.equal(wc.debugger.isAttached(), false)
  clearPointer(wc)
})

test('input goes directly to the target WebContents, including zoomed background tabs', async () => {
  const { wc, calls, world } = browser()
  world.devicePixelRatio = 2.5
  await runAction(wc, { op: 'move', x: 100, y: 12 }, allowed, 2)
  assert.deepEqual(calls, [{ method: 'sendInputEvent', params: { type: 'mouseMove', x: 125, y: 15 } }])
})

test('fill, press and scroll preserve an existing debugger session', async () => {
  const { wc, document, input, calls } = browser()
  wc.debugger.attach()
  document.hit = input
  const ref = refs(await snapshot(wc))[1]
  await runAction(wc, { op: 'fill', ref, text: '搜索' }, allowed)
  assert.equal(document.activeElement, input)
  assert.ok(calls.some(c => c.method === 'insertText' && c.params.text === '搜索'))
  await runAction(wc, { op: 'press', key: 'Enter' }, allowed)
  assert.deepEqual(calls.slice(-3).map(c => c.params.type), ['keyDown', 'char', 'keyUp'])
  await runAction(wc, { op: 'scroll', dy: 500 }, allowed)
  assert.equal(calls.at(-1).params.deltaY, 500)
  assert.equal(wc.debugger.isAttached(), true)
})

test('manual takeover cancels remaining input after a move and during a wait', async () => {
  const { wc, calls } = browser()
  const guard = () => { if (calls.length) throw new Error('user_control') }
  await assert.rejects(runAction(wc, { op: 'click', x: 100, y: 10 }, guard), /user_control/)
  assert.deepEqual(calls.map(c => c.params.type), ['mouseMove'])
  assert.equal(wc.debugger.isAttached(), false)
  let checks = 0
  await assert.rejects(runAction(wc, { op: 'wait', ms: 200 }, () => {
    if (++checks > 1) throw new Error('user_control')
  }), /user_control/)
})

test('a menu opening under the cursor between move and press cannot redirect a coordinate click', async () => {
  const { wc, document, input, calls } = browser()
  await assert.rejects(runAction(wc, { op: 'click', x: 42, y: 13 }, () => {
    if (calls.length) document.hit = input
  }))
  assert.deepEqual(calls.map(c => c.params.type), ['mouseMove'])
})

test('invalid actions, including references combined with coordinates, are rejected', () => {
  for (const action of [
    { op: 'click' }, { op: 'move', x: 2 }, { op: 'fill', ref: '@a' },
    { op: 'click', ref: '@1.2', x: 1, y: 1 }, { op: 'press' }, { op: 'scroll' },
    { op: 'wait', ms: 3001 }, { op: 'move', x: -1, y: 10 }
  ]) assert.equal(actionSchema.safeParse(action).success, false)
})
