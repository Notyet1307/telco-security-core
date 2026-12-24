import { InputError, type Batch, type EventRecord, type InputFact } from './types.ts'

// 在边界处拒绝无明确时区和实际不存在的日期。内部统一成可排序的 UTC 时间。
export function iso(value: unknown): string {
  const m = typeof value === 'string'
    ? /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,3})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(value)
    : null
  if (!m || Number(m[1]) < 1000 || (/14:/.test(m[7]) && !m[7].endsWith('14:00')))
    throw new InputError('时间须包含日期、时分秒和时区，如 2027-01-10T02:03:00+08:00')
  const t = new Date(m[0])
  const max = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
  if (!Number.isFinite(t.valueOf()) || Number(m[3]) > max || t.getUTCFullYear() > 9999)
    throw new InputError('日期无效')
  return t.toISOString()
}

type Row = Record<string, unknown>
function row(x: unknown, keys: string[], label: string): Row {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new InputError(label + ' 应为对象')
  for (const k of Object.keys(x)) if (!keys.includes(k)) throw new InputError(label + ' 未定义字段 ' + k)
  return x as Row
}

export function identifier(x: unknown, field: string): string {
  if (typeof x !== 'string' || x.length > 200 || !x.trim() || x !== x.trim() || /[\u0000-\u001f\u007f]/u.test(x))
    throw new InputError(field + ' 应为非空字符串，长度最多 200，不允许控制字符或首尾空格')
  return x
}

function event(x: unknown): EventRecord {
  const r = row(x, ['id','hostId','occurredAt','source'], '告警')
  return { id: identifier(r.id,'id'), hostId: identifier(r.hostId,'hostId'),
    occurredAt: iso(r.occurredAt), source: identifier(r.source,'source') }
}

function relation(x: unknown, isHost: boolean): InputFact {
  const [left,right] = isHost ? ['hostId','serviceId'] : ['serviceId','teamId']
  const r = row(x, ['id', left, right, 'source','validFrom','validTo','recordedAt','supersedes'], '关系')
  const validFrom = iso(r.validFrom)
  const validTo = r.validTo === null ? null : iso(r.validTo)
  if (validTo !== null && validTo <= validFrom) throw new InputError('有效结束必须晚于开始')
  return { id: identifier(r.id,'id'), kind: isHost ? 'host_service' : 'service_duty',
    from: identifier(r[left],left), to: identifier(r[right],right), validFrom, validTo,
    recordedAt: iso(r.recordedAt), source: identifier(r.source,'source'),
    supersedes: r.supersedes == null ? null : identifier(r.supersedes,'supersedes') }
}

function readRows<T>(o: Row, k: string, parse:(x:unknown)=>T): T[] {
  if (!(k in o)) return []
  const rows = o[k]
  if (!Array.isArray(rows)) throw new InputError(k + ' 必须为数组')
  return rows.map((x,i)=>{
    try { return parse(x) }
    catch (e) {
      if (e instanceof InputError) throw new InputError(k + '[' + i + '] ' + e.message)
      throw e
    }
  })
}

// events、ownership 和 duty 分别来自 SOC、资产台账和排班表。任一来源都可单独追加。
export function normalize(value: unknown): Batch {
  const b = row(value, ['scope','events','ownership','duty'], '批次')
  const scope = identifier(b.scope, 'scope')
  const events = readRows(b,'events',event)
  const facts = [...readRows(b,'ownership',x=>relation(x,true)), ...readRows(b,'duty',x=>relation(x,false))]
  if (!events.length && !facts.length) throw new InputError('批次为空')
  return { scope, events, facts }
}
