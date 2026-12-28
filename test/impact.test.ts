import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { iso, normalize } from '../src/adapter.ts'
import { impact } from '../src/impact.ts'
import { ingest, openStore } from '../src/store.ts'
import night from '../examples/01-night.json' with { type: 'json' }
import shared from '../examples/01-impact.json' with { type: 'json' }
import handover from '../examples/02-handover.json' with { type: 'json' }

const time = (minute: string) => `2027-01-10T02:${minute}:00+08:00`
const { scope, ownership, duty } = night
const at = time('20')
const asOf = time('15')

function setup(t: TestContext, batch: unknown) {
  const db = openStore(':memory:')
  t.after(() => db.close())
  ingest(db, batch)
  return db
}

test('B01 B08 B09 无告警也可查询单业务，列出两段完整证据，范围仍待核', t => {
  const db = setup(t, { scope, ownership, duty })
  const [a7, d1] = normalize({ scope, ownership: [ownership[0]], duty: [duty[0]] }).facts
  assert.deepEqual(impact(db, 'H-7', at, asOf), {
    scope, dataRevision: 1, ruleVersion: 'impact/1', host: 'H-7', at: iso(at), asOf: iso(asOf),
    rangeStatus: '范围待核', gap: null,
    services: [{ serviceId: '网上营业厅', ownershipEvidence: [a7], dutyStatus: 'ok',
      teams: [{ teamId: '渠道一班', evidence: [d1] }] }],
  })
})

test('B02 B07 B08 T01–T03 T06 H-7 两批四格：仅来源和版本均可见时改变网厅排班', t => {
  const a10 = { ...ownership[1], hostId: 'H-7', id: 'A-10', source: 'assets/A-10' }
  assert.deepEqual(shared, { ...night, ownership: [a10, ...ownership] })
  const db = setup(t, shared)
  const first = impact(db, 'H-7', at, time('11'), 1)
  ingest(db, handover)
  assert.deepEqual(impact(db, first.host, first.at, first.asOf, first.dataRevision), first)

  const facts = [...normalize(shared).facts, ...normalize(handover).facts]
  const fact = (id: string) => facts.find(f => f.id === id)!
  for (const [minute, revision, shift] of [
    ['11', 1, 'D-1'], ['11', 2, 'D-1'], ['15', 2, 'D-4'], ['15', 1, 'D-1'],
  ] as const) {
    const result = impact(db, 'H-7', at, time(minute), revision)
    assert.deepEqual(result, {
      scope, dataRevision: revision, ruleVersion: 'impact/1', host: 'H-7', at: iso(at), asOf: iso(time(minute)),
      rangeStatus: '范围待核', gap: null,
      services: [
        { serviceId: '充值中心', ownershipEvidence: [fact('A-10')], dutyStatus: 'ok',
          teams: [{ teamId: '计费一班', evidence: [fact('D-2')] }] },
        { serviceId: '网上营业厅', ownershipEvidence: [fact('A-7')], dutyStatus: 'ok',
          teams: [{ teamId: shift === 'D-1' ? '渠道一班' : '渠道二班', evidence: [fact(shift)] }] },
      ],
    })
    assert.deepEqual(impact(db, result.host, result.at, result.asOf, result.dataRevision), result)
  }
})

test('B03 B04 B05 同业务、同班组按目标收齐依据；缺班和冲突不波及充值中心', t => {
  const extra = { ...ownership[0], id: 'A-6', source: 'audit/A-6' }
  const db = setup(t, { scope, ownership: [...shared.ownership, extra], duty: [duty[1]] })
  const query = () => impact(db, 'H-7', at, asOf).services
  const [billing, missing] = query()
  assert.equal(billing.teams[0].teamId, '计费一班')
  const owners = normalize({ scope, ownership: [extra, ownership[0]] }).facts
  assert.deepEqual(missing, {
    serviceId: '网上营业厅', ownershipEvidence: owners, dutyStatus: 'duty_missing', teams: [],
  })
  const copy = { ...duty[0], id: 'D-6', source: 'audit/D-6' }
  ingest(db, { scope, duty: [copy, duty[0]] })
  const channel = { teamId: '渠道一班', evidence: normalize({ scope, duty: [duty[0], copy] }).facts }
  assert.deepEqual(query(), [billing, { ...missing, dutyStatus: 'ok', teams: [channel] }])
  const other = { ...duty[0], id: 'D-5', teamId: '候补班', source: 'roster/D-5' }
  ingest(db, { scope, duty: [other] })
  assert.deepEqual(query(), [billing, { ...missing, dutyStatus: 'duty_conflict', teams: [
    channel, { teamId: '候补班', evidence: normalize({ scope, duty: [other] }).facts },
  ] }])
})

test('B06 B08 已到期、尚未生效或截止后才记录的归属均不能补齐清单', t => {
  const db = setup(t, { scope, duty, ownership: [
    { ...ownership[0], validTo: at }, { ...ownership[0], id: 'future', validFrom: time('21') },
    { ...ownership[0], id: 'late', recordedAt: time('16') },
  ] })
  assert.deepEqual(impact(db, 'H-7', at, asOf), {
    scope, dataRevision: 1, ruleVersion: 'impact/1', host: 'H-7', at: iso(at), asOf: iso(asOf),
    rangeStatus: '范围待核', gap: '缺少拟变更时刻的有效归属证据', services: [],
  })
})

test('T04 T05 02:05 已知 02:10 换班，提前查 02:20 取二班，交界只含新班', t => {
  const db = setup(t, night)
  ingest(db, { scope, duty: handover.duty.map(row => ({ ...row, recordedAt: time('05') })) })
  const shift = (planned: string) => impact(db, 'H-7', time(planned), time('05')).services[0].teams
  assert.deepEqual(shift('09')[0].evidence, [{
    id: 'D-3', kind: 'service_duty', from: '网上营业厅', to: '渠道一班', source: 'roster/D-3',
    validFrom: iso(duty[0].validFrom), validTo: iso(time('10')), recordedAt: iso(time('05')), supersedes: 'D-1',
  }])
  for (const planned of ['10', '20']) {
    assert.deepEqual(shift(planned).map(team => [team.teamId, team.evidence.map(f => f.id)]), [['渠道二班', ['D-4']]])
  }
})

test('T05 提前评估归属交界：截止时刻刚获知的更正取代整条旧归属', t => {
  const db = setup(t, night)
  ingest(db, { scope, ownership: [
    { ...ownership[0], id: 'end', recordedAt: time('05'), validTo: time('10'), supersedes: 'A-7' },
    { ...ownership[1], id: 'start', hostId: 'H-7', recordedAt: time('05'), validFrom: time('10') },
  ] })
  const ids = (planned: string, cutoff: string, revision?: number) =>
    impact(db, 'H-7', time(planned), time(cutoff), revision).services.flatMap(s => s.ownershipEvidence.map(f => f.id))
  assert.deepEqual(ids('10', '04'), ['A-7'])
  assert.deepEqual(ids('10', '05', 1), ['A-7'])
  assert.deepEqual(ids('09', '05'), ['end'])
  assert.deepEqual(ids('10', '05'), ['start'])
})
