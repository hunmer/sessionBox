import { tokenizer } from 'acorn'

interface Point { line: number; column: number }

function starts(text: string) {
  const lines = [0]
  for (const match of text.matchAll(/\r\n?|\n|\u2028|\u2029/g)) lines.push(match.index + match[0].length)
  return lines
}

function floorIndex(values: number[], target: number) {
  let low = 0, high = values.length
  while (low + 1 < high) {
    const mid = (low + high) >>> 1
    if (values[mid] <= target) low = mid
    else high = mid
  }
  return low
}

// 只在词法单元之间插入空白，原始脚本从不重写。两组偏移量记录每次插入后的对应位置。
export function formatScript(source: string, script: { startLine: number; startColumn: number }) {
  if (source.length > 2_097_152) throw Error('脚本超过 2 MiB，请按原始行列读取')
  const raw = [0], pretty = [0]
  const parts: string[] = []
  const braces: boolean[] = []
  let last = 0, added = 0, depth = 0, previous = '', width = 0
  const tokens = tokenizer(source, { ecmaVersion: 'latest', sourceType: 'module' })
  for (const token of tokens) {
    const label = token.type.label
    const gap = source.slice(last, token.start)
    const closing = label === '}' && braces.pop()
    if (closing) depth--
    const newline = (closing && previous !== '{') || (previous === '{' && !closing) ||
      previous === ';' || (previous === '}' && ![';', ',', ')', ']', '.', 'template', '`'].includes(label)) ||
      (previous === ',' && width > 100)
    const indent = '  '.repeat(Math.min(depth, 24))
    let insert = ''
    if (newline && !gap.trim()) {
      insert = gap.includes('\n') ? (gap.endsWith('\n') ? indent : '') : '\n' + indent
    } else if (!gap && (previous === ',' || label === '{' || label === '=' || previous === '=')) {
      insert = ' '
    }
    if (insert) {
      added += insert.length
      if (added > 4_194_304 || raw.length > 400000) throw Error('格式化结果过大，请用原始行列')
      raw.push(token.start)
      pretty.push(token.start + added)
      parts.push(source.slice(last, token.start), insert)
    } else if (gap) parts.push(gap)
    parts.push(source.slice(token.start, token.end))
    if (label === '{' || label === '${') braces.push(label === '{')
    if (label === '{') depth++
    width = (newline ? depth * 2 : width) + token.end - token.start
    previous = label
    last = token.end
  }
  const text = parts.join('') + source.slice(last)
  const originalLines = starts(source), formattedLines = starts(text)
  function translate(point: Point, reverse: boolean) {
    const from = reverse ? formattedLines : originalLines
    const to = reverse ? originalLines : formattedLines
    const line = point.line - 1 - (reverse ? 0 : script.startLine)
    const column = point.column - 1 - (!reverse && !line ? script.startColumn : 0)
    const offset = from[line] + column
    if (from[line] === undefined || column < 0 || offset >= (from[line + 1] ?? (reverse ? text : source).length + 1)) {
      throw Error('位置超出脚本范围')
    }
    const index = floorIndex(reverse ? pretty : raw, offset)
    const mapped = reverse ? Math.min(raw[index + 1] ?? source.length, offset - pretty[index] + raw[index])
      : offset - raw[index] + pretty[index]
    const row = floorIndex(to, mapped)
    return { line: row + 1 + (reverse ? script.startLine : 0),
      column: mapped - to[row] + 1 + (reverse && !row ? script.startColumn : 0) }
  }
  return { text, original: (p: Point) => translate(p, true), formatted: (p: Point) => translate(p, false) }
}
