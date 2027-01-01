function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { status: 400 })
}

function number(value, min, max, name, integer = false) {
  check(Number.isFinite(value) && (!integer || Number.isInteger(value)) && value >= min && value <= max,
    `${name} 应为 ${min} 到 ${max} 的${integer ? '整数' : '数字'}`)
  return value
}

function reference(url) {
  check(typeof url === 'string' && /^https:\/\/\S+$/.test(url) && URL.canParse(url), '参考图应为 HTTPS 地址')
  return url
}

function references(value) {
  const urls = Array.isArray(value) ? value : value ? [value] : []
  check(urls.length <= 4, '每类最多 4 张参考图')
  return urls.map(reference)
}

function buildPrompt(body) {
  let prompt = typeof body.prompt === 'string' && body.prompt.trim()
  check(prompt, '缺少 prompt')
  const append = (flag, value, alias = flag) => {
    if (new RegExp(`(?:^|\\s)--(?:${flag}|${alias})(?:\\s|$)`, 'i').test(prompt)) return
    prompt += ' --' + flag + (value === true ? '' : ' ' + value)
  }
  const images = references(body.image_url)
  const styles = references(body.style_url)
  if (images.length) prompt = images.join(' ') + ' ' + prompt
  if (body.aspect_ratio) {
    check(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(body.aspect_ratio), '比例应为宽:高')
    append('ar', body.aspect_ratio, 'aspect')
  } else if (body.size && body.size !== 'auto') {
    const match = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(body.size)
    check(match, 'size 应为宽x高')
    const [, w, h] = match.map(Number)
    const gcd = (a, b) => b ? gcd(b, a % b) : a
    const divisor = gcd(w, h)
    append('ar', `${w / divisor}:${h / divisor}`, 'aspect')
  }
  if (body.version) {
    const version = String(body.version)
    check(/^(?:6(?:\.1)?|7|8(?:\.[12])?|9|niji [678])$/.test(version), '不支持的版本')
    if (version.startsWith('niji')) append('niji', version.slice(5), 'v|version')
    else append('v', version, 'version|niji')
  }
  for (const [key, flag, min, max] of [
    ['stylize', 's', 0, 1000], ['chaos', 'chaos', 0, 100], ['weird', 'weird', 0, 3000],
    ['seed', 'seed', 0, 4294967295], ['stop', 'stop', 10, 100],
    ['style_weight', 'sw', 0, 1000], ['omni_weight', 'ow', 1, 1000]
  ]) {
    if (body[key] != null) append(flag, number(body[key], min, max, key, true), key)
  }
  if (body.quality != null) {
    check([0.25, 0.5, 1, 2, 4].includes(body.quality), 'quality 无效')
    append('q', body.quality, 'quality')
  }
  if (body.image_weight != null) append('iw', number(body.image_weight, 0, 3, 'image_weight'))
  if (styles.length) append('sref', styles.join(' '))
  if (body.omni_url) append('oref', reference(body.omni_url))
  if (body.negative_prompt) append('no', body.negative_prompt)
  for (const flag of ['raw', 'tile', 'hd', 'draft']) if (body[flag] === true) append(flag, true)
  return prompt
}

export function uploadInput(body) {
  const image = body.image
  check(typeof image === 'string' && image.length <= 16 * 1024 * 1024 &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(image), '请上传 12 MiB 以内的 PNG、JPEG 或 WebP')
  return { image }
}

function edit(body) {
  if (body.action === 'canvas') {
    check(/^https:\/\/s\.mj\.run\/[\w-]+$/.test(body.edit_url), '需要已上传的编辑素材')
    const width = number(body.width, 1, 8192, 'width', true)
    const height = number(body.height, 1, 8192, 'height', true)
    return { t: 'canvas', newPrompt: buildPrompt(body), width, height, url: body.edit_url, masked: !!body.masked }
  }
  const { action, job_id: id, index = 0, strength = 'subtle' } = body
  check(typeof id === 'string' && /^[\w-]+$/.test(id), '缺少有效 job_id')
  number(index, 0, 3, 'index', true)
  const base = { t: action, id, index }
  switch (action) {
    case 'upscale':
      check(['subtle', 'creative'].includes(strength), '放大仅支持 subtle 或 creative')
      return { ...base, strength }
    case 'vary':
    case 'remix':
      check(['subtle', 'strong'].includes(strength), '变化仅支持 subtle 或 strong')
      return { ...base, strong: strength === 'strong', ...(action === 'vary'
        ? { hd: body.hd === true } : { newPrompt: buildPrompt(body) }) }
    case 'reroll':
      return { t: 'reroll', id, newPrompt: body.prompt ? buildPrompt(body) : null }
    case 'pan': {
      const direction = ['down', 'right', 'up', 'left'].indexOf(body.direction)
      check(direction >= 0, '请选择扩展方向')
      return { ...base, direction, fraction: number(body.fraction ?? 0.5, 0.1, 1, 'fraction'),
        stitch: true, newPrompt: buildPrompt(body) }
    }
    case 'zoom':
      return { ...base, t: 'outpaint', zoomFactor: Math.round(150 - 50 * number(body.zoom ?? 2, 1.01, 2, 'zoom')),
        newPrompt: buildPrompt(body) }
    default: check(false, '未知图片操作')
  }
}

export function submission(body, editing) {
  check(!body.model || body.model === 'midjourney', 'model 应为 midjourney')
  if (body.n !== undefined) number(body.n, 1, 4, 'n', true)
  check(!body.response_format || body.response_format === 'url', '仅支持 url')
  check(!body.speed || ['fast', 'relax', 'turbo'].includes(body.speed), '无效的速度')
  const urls = references(body.edit_urls)
  const omni = body.omni_url || body.omni_weight != null || /(?:^|\s)--(?:oref|ow)\b/i.test(body.prompt)
  const payload = editing ? edit(body) : {
    t: 'imagine', prompt: buildPrompt({ ...body, version: body.version ?? (omni ? '7' : '9') })
  }
  if (urls.length) {
    check(!editing && !omni, 'edit_urls 仅用于生图，不能与 V7 主体参考混用')
    check(!/(?:^|\s)--(?:tile|edit|cref)\b/i.test(payload.prompt), 'edit_urls 不能与 --tile、--edit 或 --cref 混用')
    payload.prompt += ' --edit ' + urls.join(' ')
  }
  if (!editing) {
    const version = payload.prompt.match(/(?:^|\s)--(?:v|version|niji)\s+([\d.]+)/i)?.[1]
    if (omni) check(version === '7', 'Omni Reference 仅支持 V7，V9 请使用 edit_urls')
    if (/(?:^|\s)--edit\s/i.test(payload.prompt)) {
      check(/^(?:8(?:\.[12])?|9(?:\.0)?)$/.test(version), 'edit_urls 需要 V8.x 或 V9')
      // 与 Imagine 网页一致，V9 人物参考由 V8.2 Edit Model 执行。
      payload.t = 'edit_diffusion'
      payload.parentJob = null
      payload.prompt = payload.prompt.replace(/(^|\s)--(?:v|version)\s+9(?:\.0)?(?=\s|$)/i, '$1--v 8.2')
    }
  }
  return { payload, speed: body.speed, images: references(body.image_url).length,
    styles: references(body.style_url).length, characters: urls.length || Number(!!body.omni_url) }
}
