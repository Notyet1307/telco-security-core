import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignment } from '../src/assignment.ts'
import { ingest, openStore } from '../src/store.ts'
import { InputError, NotFound } from '../src/types.ts'
import night from '../examples/01-night.json' with { type: 'json' }
import handover from '../examples/02-handover.json' with { type: 'json' }

const at = '2027-01-10T02:15:00+08:00'

test('A04 交接按版本找告警，可见更正整条替换旧排班，即使更正已到期', t => {
  const db = openStore(':memory:')
  t.after(() => db.close())
  const { scope, ownership, duty, events } = night
  ingest(db, { scope, ownership, duty })
  ingest(db, { scope, events })
  assert.throws(() => assignment(db, 'E-017', at, 1), NotFound)
  assert.throws(() => assignment(db, 'E-017', '2027-01-10T02:02:59+08:00'), InputError)
  const before = assignment(db, 'E-017', at)
  assert.equal(before.teamId, '渠道一班')
  ingest(db, { scope, duty: [handover.duty[0]] }) // 仅 D-3，未补后半班
  assert.deepEqual(assignment(db, 'E-017', at, 2), before)
  assert.equal(assignment(db, 'E-017', '2027-01-10T02:11:59+08:00').teamId, '渠道一班')
  const gap = assignment(db, 'E-017', '2027-01-10T02:12:00+08:00')
  assert.equal(gap.reason, 'duty_missing')
  assert.equal(gap.teamId, null)
  assert.deepEqual(gap.evidence, [{
    id: 'A-7', kind: 'host_service', from: 'H-7', to: '网上营业厅', source: 'assets/A-7',
    validFrom: '2026-12-31T16:00:00.000Z', validTo: null,
    recordedAt: '2026-12-31T16:00:00.000Z', supersedes: null,
  }])
})

test('A04 同目标证据交错时，交接仍按记录 ID 返回全部归属，不按目标重排或选班', t => {
  const db = openStore(':memory:')
  t.after(() => db.close())
  const [first, second] = night.ownership
  ingest(db, { ...night, ownership: [
    { ...first, id: 'A-9', source: 'other/A-9' }, { ...second, hostId: 'H-7' }, first,
  ] })
  const result = assignment(db, 'E-017', at)
  assert.equal(result.status, 'needs_review')
  assert.equal(result.reason, 'service_conflict')
  assert.equal(result.serviceId, null)
  assert.equal(result.teamId, null)
  assert.deepEqual(result.evidence.map(f => f.source), ['assets/A-7', 'assets/A-8', 'other/A-9'])
})
