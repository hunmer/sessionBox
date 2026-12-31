import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { actionSchema, clearPointer, runAction, snapshot } from './page-actions.ts'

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
