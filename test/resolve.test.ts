import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAssignment } from '../src/resolve.ts'
import type { EventRecord, Fact } from '../src/types.ts'

const time = (clock: string) => `2027-01-08T${clock}:00.000Z`
const alert: EventRecord = {
  id: 'E-017', hostId: 'H-7', occurredAt: time('02:03'), source: 'SOC',
}
const service: Fact = {
  id: 'S1', kind: 'host_service', from: 'H-7', to: 'app-A',
  validFrom: time('01:00'), validTo: null, recordedAt: time('01:00'), source: 'CMDB',
}
const duty: Fact = {
  id: 'D1', kind: 'service_duty', from: 'app-A', to: 'team-A',
  validFrom: time('01:00'), validTo: null, recordedAt: time('01:00'), source: 'roster',
}

test('事发后业务归属变更，仍找原业务在查询时当班的班组', () => {
  const original = { ...service, validTo: time('02:04') }
  const moved = { ...service, id: 'S2', to: 'app-B', validFrom: time('02:04') }
  const early = { ...duty, validTo: time('02:05') }
  const current = { ...duty, id: 'D2', to: 'team-B', validFrom: time('02:05') }
  const unrelated = { ...duty, id: 'D3', from: 'app-B', to: 'team-C' }
  const result = resolveAssignment(alert, time('02:05'), [moved, early, unrelated, original, current])
  assert.deepEqual(result, {
    status: 'suggested', serviceId: 'app-A', teamId: 'team-B', reason: 'ok',
    evidence: [original, current],
  })
})

test('归属在事发时刻换手，刚到期的旧关系不参与判定', () => {
  const previous = { ...service, id: 'S0', to: 'app-previous', validTo: alert.occurredAt }
  const current = { ...service, validFrom: alert.occurredAt }
  const result = resolveAssignment(alert, time('02:05'), [previous, current, duty])
  assert.equal(result.reason, 'ok')
  assert.deepEqual(result.evidence, [current, duty])
})

test('归属晚到，仅从录入时刻起可供回查，不能改写之前的建议', () => {
  const late = { ...service, recordedAt: time('02:10') }
  const facts = [late, duty]
  const before = resolveAssignment(alert, time('02:05'), facts)
  assert.deepEqual(before, {
    status: 'needs_review', serviceId: null, teamId: null, reason: 'service_missing', evidence: [],
  })
  assert.deepEqual(resolveAssignment(alert, time('02:10'), facts), {
    status: 'suggested', serviceId: 'app-A', teamId: 'team-A', reason: 'ok', evidence: [late, duty],
  })
  assert.deepEqual(resolveAssignment(alert, time('02:05'), facts), before)
})

test('仅有其他主机、过期或尚未生效的归属，不能猜测业务', () => {
  const other = { ...service, id: 'S2', from: 'H-8' }
  const expired = { ...service, validTo: time('02:02') }
  const future = { ...service, id: 'S3', validFrom: time('02:04') }
  for (const facts of [[], [other, expired, future, duty]]) {
    assert.deepEqual(resolveAssignment(alert, time('02:05'), facts), {
      status: 'needs_review', serviceId: null, teamId: null, reason: 'service_missing', evidence: [],
    })
  }
})

test('业务归属冲突，即使只有一个业务有班组也不能越过冲突推荐', () => {
  const other = { ...service, id: 'S2', to: 'app-B', source: 'app-registry' }
  assert.deepEqual(resolveAssignment(alert, time('02:05'), [other, duty, service]), {
    status: 'needs_review', serviceId: null, teamId: null, reason: 'service_conflict',
    evidence: [service, other],
  })
})

test('排班过期、未来生效或晚到，保留已确认的业务，不泄露未来排班', () => {
  const expired = { ...duty, validTo: time('02:05') }
  const late = { ...duty, id: 'D2', recordedAt: time('02:06') }
  const future = { ...duty, id: 'D3', validFrom: time('02:07') }
  const facts = [late, expired, service, future]
  assert.deepEqual(resolveAssignment(alert, time('02:05'), facts), {
    status: 'needs_review', serviceId: 'app-A', teamId: null, reason: 'duty_missing', evidence: [service],
  })
  assert.deepEqual(resolveAssignment(alert, time('02:06'), facts).evidence, [service, late])
})

test('排班存在不同目标，保留业务并按关系顺序展示全部有效证据', () => {
  const other = { ...duty, id: 'D2', to: 'team-B', source: 'shift-log' }
  assert.deepEqual(resolveAssignment(alert, time('02:05'), [other, duty, service]), {
    status: 'needs_review', serviceId: 'app-A', teamId: null, reason: 'duty_conflict',
    evidence: [service, duty, other],
  })
})

test('同目标多份证据不冲突，输入顺序不影响输出，原数组和记录保持原样', () => {
  const service2 = { ...service, id: 'S2', source: 'app-registry' }
  const duty2 = { ...duty, id: 'D2', source: 'shift-log' }
  const facts = [duty2, service2, duty, service]
  const original = structuredClone(facts)
  const result = resolveAssignment(alert, time('02:05'), facts)
  assert.deepEqual(result, {
    status: 'suggested', serviceId: 'app-A', teamId: 'team-A', reason: 'ok',
    evidence: [service, service2, duty, duty2],
  })
  assert.deepEqual(facts, original)
  assert.deepEqual(resolveAssignment(alert, time('02:05'), [...facts].reverse()), result)
})
