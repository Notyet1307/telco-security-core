import { parse } from 'csv-parse/sync'
import { isDeepStrictEqual } from 'node:util'
import { identifier, iso, normalize } from '../adapter.ts'
import { InputError } from '../types.ts'

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new InputError(message)
}

export function exact(value: unknown, fields: string[], label: string) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    isDeepStrictEqual(Object.keys(value).sort(), [...fields].sort()), `${label} 字段缺失或未定义：只允许 ${fields.join(',')}`)
}

export type Rules = {
  delimiter: string, format: string, zone: string, open: string,
  hosts: 'same' | Record<string, string>, services: Record<string, string>,
  relations: Record<string, 'direct' | 'exclude'>, changes: 'incremental', corrections: 'none' | 'supersedes',
}
export type Guide = { rules: Rules, notes: string, sampleColumns: string[] }
export type Mapping = {
  id: string, host: string, service: string, relation: string, start: string, end: string,
  recorded: string, corrects: string | null, format: string, zone: string, open: string,
}
export const columns = ['id', 'host', 'service', 'relation', 'start', 'end', 'recorded'] as const
export const formats = ['YYYY/MM/DD HH:mm', 'YYYY-MM-DD HH:mm', 'YYYY/MM/DD HH:mm:ss',
  'YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DDTHH:mm:ss', 'YYYYMMDDHHmmss', 'YYYYMMDDHHmm', 'ISO']

export function table(bytes: Uint8Array, delimiter: string) {
  check([',', ';', '\t', '|'].includes(delimiter), '需要确认分隔符')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const records: string[][] = parse(text, { delimiter, record_delimiter: ['\r\n', '\n', '\r'] })
  check(records.length, '缺少表头')
  const header = records[0].map(name => identifier(name, '表头'))
  check(new Set(header).size === header.length, '表头重复，列有歧义')
  // 严格解析不跳行。每条记录占一行，另计引号内的物理换行；info.lines 会把其中的 CRLF 计两次。
  let next = 2
  const rows = records.slice(1).map(record => {
    const line = next++
    for (const cell of record) next += cell.match(/\r\n|\r|\n/g)?.length ?? 0
    return { line, cells: Object.fromEntries(header.map((k, j) => [k, record[j]])) }
  })
  return { header, rows }
}
export type Table = ReturnType<typeof table>

// 统计覆盖全表；仅明确准许的列可携带至多两个不同值。
export function profile({ header, rows }: Table, allowed: string[]) {
  check(Array.isArray(allowed) && allowed.every(c => header.includes(c)), '样例列未核准或结构已变')
  return header.map(name => {
    const values = rows.map(r => r.cells[name])
    const distinct = [...new Set(values)]
    return { name, empty: values.filter(v => v === '').length, repeats: values.length - distinct.length,
      distinct: distinct.length, samples: allowed.includes(name) ? distinct.slice(0, 2).map(s => s.slice(0, 48)) : [] }
  })
}

function dictionary(values: Record<string, string>, label: string) {
  check(values && typeof values === 'object' && !Array.isArray(values) && Object.keys(values).length,
    `请确认${label}码表及其含义`)
  for (const [key, value] of Object.entries(values)) {
    identifier(key, label)
    identifier(value, label)
  }
}

function validate(header: string[], rules: Rules, map: Mapping) {
  exact(rules, ['delimiter','format','zone','open','hosts','services','relations','changes','corrections'], '业务口径')
  dictionary(rules.relations, '关系（直接承载或排除）')
  check(Object.values(rules.relations).every(v => ['direct','exclude'].includes(v)), '关系类型待核')
  dictionary(rules.services, '业务')
  if (rules.hosts !== 'same') dictionary(rules.hosts, '主机与 SOC 标识')
  check(rules.changes === 'incremental' && ['none','supersedes'].includes(rules.corrections), '请确认增量及更正口径')
  check(formats.includes(rules.format) && typeof rules.open === 'string' && rules.open.length <= 48,
    '请确认时间格式和无截止值')
  check(typeof rules.zone === 'string' && (rules.format === 'ISO' ? rules.zone === 'embedded' :
    /^(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.test(rules.zone)), '请确认时间口径和时区')
  exact(map, [...columns,'corrects','format','zone','open'], '映射')
  for (const key of ['format','zone','open'] as const) check(map[key] === rules[key], `时间口径与资料不符：${key}`)
  check((map.corrects === null) === (rules.corrections === 'none'), '更正列与资料不符')
  const used = columns.map(k => map[k])
  if (map.corrects !== null) used.push(map.corrects)
  check(used.every(k => header.includes(k)) && used.length === new Set(used).size, '映射缺列或列有歧义')
}

function instant(raw: string, { format, zone }: Rules) {
  if (format === 'ISO') return iso(raw)
  const pattern = format.replace(/YYYY|MM|DD|HH|mm|ss/g, key => key === 'YYYY' ? '(\\d{4})' : '(\\d{2})')
  const parts = new RegExp(`^${pattern}$`).exec(raw)
  check(parts, '时间不符合已确认格式')
  const [, y, m, d, h, min, s = '00'] = parts
  return iso(`${y}-${m}-${d}T${h}:${min}:${s}${zone}`)
}

export type Expected = [string, string][] // 来源 ID、业务 ID，由独立审核资料提供
export function convert(input: Table, scope: string, source: string, rules: Rules, map: Mapping) {
  validate(input.header, rules, map)
  const seen = new Map<string, Record<string, string>>()
  const ownership = []
  const counts = { accepted: 0, excluded: 0, pending: 0, error: 0 }
  let duplicates = 0
  const rows = input.rows.map(({ line, cells }) => {
    const id = cells[map.id]
    const ref = `${source}/${id}`
    const prior = seen.get(id)
    if (id && prior) {
      duplicates++
      check(isDeepStrictEqual(prior, cells), `来源记录 ID 重用且内容不同，第 ${line} 行`)
    }
    seen.set(id, cells)
    function result(status: keyof typeof counts, reason: string) {
      counts[status]++
      return { line, id, source: ref, status, reason, duplicate: !!id && !!prior }
    }
    try {
      identifier(id, '来源记录 ID')
      const code = cells[map.relation]
      if (!Object.hasOwn(rules.relations, code)) return result('pending', '关系码未知')
      if (rules.relations[code] === 'exclude') return result('excluded', '已确认非直接承载')
      const service = cells[map.service], host = cells[map.host]
      if (!Object.hasOwn(rules.services, service)) return result('pending', '业务未核实，部门不能代替业务')
      if (rules.hosts !== 'same' && !Object.hasOwn(rules.hosts, host)) return result('pending', '主机与 SOC 对应关系待核')
      const row = { id, source: ref, hostId: rules.hosts === 'same' ? host : rules.hosts[host],
        serviceId: rules.services[service], validFrom: instant(cells[map.start], rules),
        validTo: cells[map.end] === rules.open ? null : instant(cells[map.end], rules),
        recordedAt: instant(cells[map.recorded], rules), supersedes: map.corrects && cells[map.corrects] || null }
      normalize({ scope, ownership: [row] })
      ownership.push(row)
      return result('accepted', prior ? '重复记录，提交时去重' : '直接承载，业务和主机已匹配')
    } catch (e) {
      if (!(e instanceof InputError)) throw e
      return result('error', e.message)
    }
  })
  return { total: rows.length, counts, duplicates, rows, batch: { scope, ownership } }
}

export function verifyExpected(report: ReturnType<typeof convert>, expected: Expected | null) {
  if (expected === null) return // 无固定答案，由独立审核人核对本批明细
  const actual = report.batch.ownership.map(r => [r.id, r.serviceId])
  const sorted = (pairs: string[][]) => pairs.map(p => JSON.stringify(p)).sort()
  check(isDeepStrictEqual(sorted(actual), sorted(expected)), '来源 ID 和业务名单与独立预期不符')
}
