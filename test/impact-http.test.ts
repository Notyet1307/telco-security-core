import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { localApi } from '../src/http.ts'
import { currentRevision, importFile, openStore } from '../src/store.ts'
import night from '../examples/01-night.json' with { type: 'json' }
import shared from '../examples/01-impact.json' with { type: 'json' }
import handover from '../examples/02-handover.json' with { type: 'json' }

const host = 'H-7'
const at = '2027-01-10T02:20:00+08:00'
const asOf = '2027-01-10T02:15:00+08:00'

async function serve(t: TestContext, batch: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'impact-'))
  const file = join(dir, 'core.db')
  importFile(file, batch)
  const reader = openStore(file, true)
  const api = localApi(reader)
  t.after(async () => {
    api.close()
    await once(api, 'close')
    reader.close()
    rmSync(dir, { recursive: true, force: true })
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  const addr = api.address()
  assert.ok(addr && typeof addr !== 'string')
  const base = `http://127.0.0.1:${addr.port}/v1/`
  async function query(route: string, params: Record<string, string>) {
    const response = await fetch(base + route + '?' + new URLSearchParams(params))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    return response.json()
  }
  return { file, reader, base, query }
}

test('A06 单业务两段证据同刻相同', async t => {
  const { query } = await serve(t, night)
  const occurred = night.events[0].occurredAt
  const event = 'E-017'
  const single = await query('assignment', { event, at: occurred, revision: '1' })
  const one = await query('impact', { host, at: occurred, asOf: occurred, revision: '1' })
  assert.equal(single.reason, 'ok')
  assert.equal(single.asOf, one.asOf)
  assert.equal(single.dataRevision, one.dataRevision)
  const [service] = one.services
  assert.deepEqual(single.evidence, [...service.ownershipEvidence, ...service.teams[0].evidence])
})

test('A06 多业务只对齐事发归属，交接不推荐班组', async t => {
  const { query, file } = await serve(t, shared)
  importFile(file, handover)
  const occurred = night.events[0].occurredAt
  const conflict = await query('assignment', { event: 'E-017', at: asOf, revision: '2' })
  const many = await query('impact', { host, at: occurred, asOf, revision: '2' })
  assert.equal(conflict.reason, 'service_conflict')
  assert.equal(conflict.teamId, null)
  assert.equal(conflict.asOf, many.asOf)
  assert.equal(conflict.event.occurredAt, many.at)
  assert.equal(conflict.dataRevision, many.dataRevision)
  assert.equal(many.services.length, 2)
  assert.deepEqual(conflict.evidence, many.services.flatMap((s: { ownershipEvidence: unknown[] }) => s.ownershipEvidence))
})

test('B09 T03 A07 只导入关系，默认取本次查询时间和最新版本，追加更正后可完整回放', async t => {
  const { scope, ownership, duty } = night
  const recordedAt = '2000-01-01T00:00:00Z'
  const { query, file } = await serve(t, { scope,
    ownership: [{ ...ownership[0], recordedAt }], duty: [{ ...duty[0], recordedAt }],
  })
  const before = new Date().toISOString()
  const first = await query('impact', { host, at })
  assert.ok(first.asOf >= before && first.asOf <= new Date().toISOString())
  assert.equal(first.dataRevision, 1)
  assert.equal(first.at, '2027-01-09T18:20:00.000Z')
  assert.equal(first.services[0].teams[0].teamId, '渠道一班')
  importFile(file, { scope, duty: handover.duty.map(row => ({ ...row, recordedAt: '2001-01-01T00:00:00Z' })) })
  const latest = await query('impact', { host, at })
  assert.equal(latest.dataRevision, 2)
  assert.equal(latest.services[0].teams[0].teamId, '渠道二班')
  assert.deepEqual(await query('impact', {
    host: first.host, at: first.at, asOf: first.asOf, revision: String(first.dataRevision),
  }), first)
})

test('B06 A07 缺归属返回 200，拒绝无效输入、非本机 Host 和写入，库文件逐字节不变', async t => {
  const { query, base, file, reader } = await serve(t, night)
  const before = readFileSync(file)
  const missing = await query('impact', { host: 'unknown', at, asOf })
  assert.deepEqual(missing.services, [])
  assert.equal(missing.rangeStatus, '范围待核')
  assert.match(missing.gap, /缺少.*归属/)
  const url = base + 'impact?'
  const valid = new URLSearchParams({ host, at, asOf, revision: '1' })
  const invalid = [new URLSearchParams({ at }), new URLSearchParams({ host })]
  for (const key of valid.keys()) {
    const duplicate = new URLSearchParams(valid)
    duplicate.append(key, valid.get(key)!)
    invalid.push(duplicate)
  }
  const badTimes = ['', '2027-02-29T02:10:00Z', '2027-01-10T02:10:00', '2027-01-10T02:10:00+14:01']
  for (const [key, values] of Object.entries({
    host: ['', ' H-7', 'H-7\n', 'x'.repeat(201)], at: badTimes, asOf: badTimes,
    revision: ['', '-1', '0', '01', '1.2', '1e0', '9007199254740992', '2'],
    scope: ['other'], event: ['E-017'], extra: ['1'],
  })) {
    for (const value of values) {
      const params = new URLSearchParams(valid)
      params.set(key, value)
      invalid.push(params)
    }
  }
  for (const params of invalid) assert.equal((await fetch(url + params)).status, 400, params.toString())
  const old = base + 'assignment?' + new URLSearchParams({ event: 'E-017', at, asOf })
  assert.equal((await fetch(old)).status, 400)
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const response = await fetch(url + valid, { method })
    assert.equal(response.status, 405)
    assert.equal(response.headers.get('allow'), 'GET')
  }
  const [rejected] = await once(get(url + valid, { headers: { Host: 'other.invalid' } }), 'response')
  rejected.resume()
  assert.equal(rejected.statusCode, 403)
  assert.equal(currentRevision(reader), 1)
  assert.deepEqual(readFileSync(file), before)
})
