/**
 * 对 diff 友好的 JSON：对象逐键换行缩进；坐标点 [x, z] 和纯数字数组写在一行；
 * 一条折线 / 一个环（点的数组）也写在一行 —— 重新生成后，git diff 能看出是哪条路、哪片水变了。
 */
const isNumArr = (v) => Array.isArray(v) && v.length <= 4 && v.every((x) => typeof x === 'number')
const isPtArr = (v) => Array.isArray(v) && v.length > 0 && v.every(isNumArr)

export function stableStringify(value, indent = '') {
  const next = indent + '  '
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (isNumArr(value) || isPtArr(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    // 短小的标量数组（如 aliases、heightRange）写在一行
    if (value.every((v) => v === null || typeof v !== 'object') && JSON.stringify(value).length <= 80) return JSON.stringify(value)
    return `[\n${value.map((v) => next + stableStringify(v, next)).join(',\n')}\n${indent}]`
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined)
  if (!keys.length) return '{}'
  // 小对象（如 metrics 的一项、bounds、palette）写在一行
  const flat = JSON.stringify(value)
  if (flat.length <= 100 && keys.every((k) => value[k] === null || typeof value[k] !== 'object' || isNumArr(value[k]))) return flat.replace(/,"/g, ', "').replace(/(?<!\\)":/g, '": ')
  return `{\n${keys.map((k) => `${next}${JSON.stringify(k)}: ${stableStringify(value[k], next)}`).join(',\n')}\n${indent}}`
}

export const toFile = (v) => stableStringify(v) + '\n'
