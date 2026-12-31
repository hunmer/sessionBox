// 图层和笔画只存在于本地。只上传导出的合成图。
const studio = (() => {
  const canvas = $('stage')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const mask = document.createElement('canvas')
  const pen = mask.getContext('2d')
  const layers = [], strokes = []
  let active, drag

  function stroke(path) {
    pen.globalCompositeOperation = path.erase ? 'source-over' : 'destination-out'
    pen.lineWidth = path.size
    pen.lineCap = pen.lineJoin = 'round'
    pen.beginPath()
    const first = path.points[0]
    pen.moveTo(first.x, first.y)
    pen.lineTo(first.x + 0.01, first.y)
    for (const point of path.points) pen.lineTo(point.x, point.y)
    pen.stroke()
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (const layer of layers) {
      if (layer.hidden) continue
      ctx.save()
      ctx.translate(layer.x, layer.y)
      ctx.rotate(layer.rotate * Math.PI / 180)
      ctx.globalAlpha = layer.opacity / 100
      const scale = layer.fit * layer.scale / 100
      ctx.scale(scale, scale)
      ctx.drawImage(layer.image, -layer.image.width / 2, -layer.image.height / 2)
      ctx.restore()
    }
    ctx.save()
    ctx.globalCompositeOperation = 'destination-out'
    ctx.drawImage(mask, 0, 0)
    ctx.restore()
    $('undo').disabled = $('resetMask').disabled = !strokes.length
  }

  function redrawMask() {
    pen.clearRect(0, 0, mask.width, mask.height)
    strokes.forEach(stroke)
    draw()
  }

  function sync() {
    $('resume').hidden = true
    $('studio').hidden = !layers.length
    actionChanged()
    if (!layers.length) return
    $('dims').textContent = canvas.width + ' × ' + canvas.height
    $('layers').replaceChildren(...layers.map((layer, i) =>
      new Option((layer.hidden ? '隐藏 · ' : '') + (i + 1) + ' · ' + layer.name, i)).reverse())
    const index = layers.indexOf(active)
    $('layers').value = index
    $('raise').disabled = index === layers.length - 1
    $('lower').disabled = index === 0
    $('toggleLayer').textContent = active.hidden ? '显示' : '隐藏'
    for (const key of ['scale','rotate','opacity']) $(key).value = active[key]
    draw()
  }

  function reset() {
    for (const layer of layers) layer.image.close()
    layers.length = strokes.length = 0
    active = drag = null
    canvas.width = mask.width = 1
    sync()
  }

  async function add(blob, name) {
    if (!['image/png','image/jpeg','image/webp'].includes(blob.type)) throw Error('需要 PNG、JPEG 或 WebP 图片')
    const image = await createImageBitmap(blob)
    if (!layers.length) {
      const ratio = Math.min(1, 4096 / Math.max(image.width, image.height))
      canvas.width = mask.width = Math.max(1, Math.round(image.width * ratio))
      canvas.height = mask.height = Math.max(1, Math.round(image.height * ratio))
    }
    active = { image, name, x: canvas.width / 2, y: canvas.height / 2, rotate: 0, opacity: 100,
      fit: Math.min(canvas.width / image.width, canvas.height / image.height), scale: layers.length ? 60 : 100 }
    layers.push(active)
    clearSelection()
    $('tool').value = layers.length > 1 ? 'move' : 'erase'
    sync()
    $('studio').scrollIntoView({ block:'nearest' })
    say('画布已更新，填写提示词后提交重绘')
  }

  $('local').onclick = () => $('files').click()
  $('files').onchange = async event => {
    const files = Array.from(event.target.files)
    event.target.value = ''
    try { for (const file of files) await add(file, file.name) } catch (e) { say(e.message) }
  }
  $('addSelected').onclick = async () => {
    try {
      const response = await fetch(selected.local)
      if (!response.ok) throw Error('原图加载失败，请重试')
      await add(await response.blob(), '历史图片')
    } catch (e) { say(e.message) }
  }
  $('closeStudio').onclick = () => { if (confirm('清空所有本地图层和笔画？')) reset() }
  $('layers').onchange = () => { active = layers[$('layers').value]; sync() }
  for (const key of ['scale','rotate','opacity']) $(key).oninput = () => { active[key] = Number($(key).value); draw() }
  for (const [button, delta] of [['raise',1],['lower',-1]]) $(button).onclick = () => {
    const index = layers.indexOf(active)
    layers.splice(index, 1)
    layers.splice(index + delta, 0, active)
    sync()
  }
  $('toggleLayer').onclick = () => { active.hidden = !active.hidden; sync() }
  $('removeLayer').onclick = () => {
    if (layers.length === 1) return $('closeStudio').click()
    layers.splice(layers.indexOf(active), 1)
    active.image.close()
    active = layers.at(-1)
    sync()
  }
  $('resetMask').onclick = () => { strokes.length = 0; redrawMask() }
  $('undo').onclick = () => { strokes.pop(); redrawMask() }
  function point(event) {
    const rect = canvas.getBoundingClientRect()
    return { x:(event.clientX - rect.left) * canvas.width / rect.width,
      y:(event.clientY - rect.top) * canvas.height / rect.height }
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || drag) return
    canvas.setPointerCapture(event.pointerId)
    const start = point(event)
    drag = { start, id:event.pointerId, x:active.x, y:active.y }
    if ($('tool').value !== 'move') {
      drag.path = { erase:$('tool').value === 'erase', size:Number($('brush').value), points:[start] }
      strokes.push(drag.path)
      stroke(drag.path)
      draw()
    }
  }
  canvas.onpointermove = event => {
    if (drag?.id !== event.pointerId) return
    const pos = point(event)
    if (drag.path) {
      stroke({ ...drag.path, points:[drag.path.points.at(-1), pos] })
      drag.path.points.push(pos)
    } else {
      active.x = drag.x + pos.x - drag.start.x
      active.y = drag.y + pos.y - drag.start.y
    }
    draw()
  }
  canvas.onlostpointercapture = () => { drag = null }
  $('export').onclick = () => {
    const link = document.createElement('a')
    link.download = 'midjourney-canvas.png'
    link.href = canvas.toDataURL()
    link.click()
  }
  async function upload() {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let visible = false, masked = false
    for (let i=3; i<pixels.length; i+=4) {
      if (pixels[i] < 128) masked = true
      else visible = true
      if (visible && masked) break
    }
    if (!visible) throw Error('画布无可见内容')
    say('正在上传合成图…')
    const result = await request('images/uploads', { image:canvas.toDataURL('image/png') })
    return { ...result, masked }
  }
  $('resume').onclick = () => { clearSelection(); sync() }
  $('uploadRef').onclick = () => run(async () => {
    const target = $('target').value
    const result = await upload()
    clearSelection()
    fields[target].value = result.url
    $('refs').open = true
    $('studio').hidden = true
    $('resume').hidden = false
    actionChanged()
    say('已设为参考图，按生成按钮即可使用')
  })
  return { reset, upload }
})()
