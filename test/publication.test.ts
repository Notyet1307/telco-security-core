import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { assignment } from '../src/assignment.ts'
import { impact } from '../src/impact.ts'
import { normalize } from '../src/adapter.ts'
import { currentRevision, openStore } from '../src/store.ts'
import { examples, pilot } from './pilot.ts'
import b from '../examples/control/b-map.json' with { type:'json' }
import guide from '../examples/control/b-guide.json' with { type:'json' }
import checks from '../examples/control/b-check.json' with { type:'json' }
import night from '../examples/01-night.json' with { type:'json' }
import shared from '../examples/01-impact.json' with { type:'json' }

const time = (clock:string) => `2027-01-10T${clock}:00+08:00`
const cutoff = time('02:15'), at = time('02:20')
const services = (result: ReturnType<typeof impact>) => result.services.map(s=>s.serviceId).sort()

test('B04 B05 B07 C12 甲按截止预览，显式批准有效子集，回执与重启回查一致', t => {
  const {db,file,state,prepare,sign,run,deny} = pilot(t)
  const before = state()
  const ticket = prepare()
  const { candidate,comparison } = run('reviewer','inspect',{ticket})
  assert.deepEqual(state(),before)
  assert.equal(candidate.confirmed.signer,'business')
  assert.equal(comparison.before[1].alert.reason,'service_missing')
  assert.deepEqual(services(comparison.after[0].impact),['网厅'])
  assert.deepEqual(services(comparison.after[1].impact),['充值','网厅'])
  for (const scenario of comparison.after) assert.equal(scenario.impact.rangeStatus,'范围待核')
  assert.equal(comparison.after[1].alert.reason,'duty_missing')
  assert.equal(comparison.after[1].alert.serviceId,'网厅')
  deny(()=>sign(ticket,'a',false),/子集/)
  const approval = sign(ticket)
  const receipt = run('publisher','publish',{approval})
  deny(()=>run('adapter','preview'),/已提交/)
  const trace = run('reviewer','trace')
  assert.deepEqual(trace.receipt,receipt)
  assert.equal(trace.approval.consumed,receipt.at)
  assert.equal(trace.approval.reviewer,'reviewer')
  assert.equal(receipt.executor,'publisher')
  assert.equal(receipt.policyVersion,'pilot/1')
  assert.match(receipt.decisions.join(','),/PublishFacts:allow:policy/)
  assert.equal(receipt.baseRevision,1)
  assert.equal(receipt.result.revision,2)
  assert.equal(trace.candidate.report.rows[1].line,3)
  assert.deepEqual(trace.candidate.report.batch.ownership.map((r:{source:string}) => r.source),['ledger/G831','ledger/G846'])
  const reader = openStore(file,true)
  t.after(()=>reader.close())
  assert.deepEqual(reader.prepare('SELECT id FROM fact ORDER BY id').all().map(r=>r.id),['G831','G846'])
  assert.deepEqual(assignment(reader,'alert',cutoff),comparison.after[1].alert)
  assert.deepEqual(impact(reader,'VM-726',at,cutoff),comparison.after[1].impact)
  assert.deepEqual(assignment(reader,'alert',cutoff,1),comparison.before[1].alert)
})

test('A02 A06 B08 空基线接乙，断开模型处理增量；每批重审，重复不加版本、同 ID 异内容拒绝', t => {
  const {dir,db,register,run,prepare,sign,deny} = pilot(t,null)
  register('first',examples('b.csv'),guide,checks)
  const first = prepare('first',b)
  const approval = sign(first,'first')
  assert.equal(run('publisher','publish',{job:'first',approval}).baseRevision,0)
  const query = (planned:string) => services(impact(db,'VN-047',planned,cutoff))
  assert.deepEqual(query(at),['网厅'])
  for (const job of ['second','replay']) {
    register(job,examples('b-delta.csv'),guide,checks)
    const d = run('adapter','reuse',{job,version:1})
    assert.equal(d.failure,null)
    assert.equal(d.report.batch.ownership[0].id,'003')
    const partial = run('adapter','preview',{job})
    assert.deepEqual(Object.keys(partial).sort(),['isolated','revision','ticket'])
    deny(()=>run('publisher','publish',{job,approval}),/审批不存在/)
    const result = run('publisher','publish',{job,approval:sign(partial.ticket,job)}).result
    assert.equal(result.skipped,job==='replay'?1:0)
    assert.equal(result.revision,2)
    assert.deepEqual(query(at),['充值','网厅'])
    assert.deepEqual(query(time('04:00')),['网厅'])
  }
  const bad = join(dir,'changed.csv')
  writeFileSync(bad,readFileSync(examples('b-delta.csv'),'utf8').replace('SV-35','SV-21'))
  register('bad',bad,guide,checks)
  run('adapter','reuse',{job:'bad',version:1})
  deny(()=>run('adapter','preview',{job:'bad'}),/ID 重用/)
})

test('B06 B07 B09 只叠加 A-10：交接变冲突、影响一变二，试算不污染原库；更正后双时态回放', t => {
  const {dir,db,register,prepare,run,sign} = pilot(t,night,'assets')
  const job = 'night'
  const file = join(dir,'assets.csv')
  const header = 'RID,NEK,ROLE,SKEY,ORG,ON_UTC,OFF_UTC,POST_UTC,PREV\n'
  writeFileSync(file,header+'A-10,H-7,RUN,SV-35,,2026-12-31 16:00,OPEN,2026-12-31 16:00,\n')
  const g = { ...guide, notes:'已确认引用上条记录 ID 更正', rules:{...guide.rules,corrections:'supersedes',services:{'SV-35':'充值中心'}} }
  const q = { queries:[{host:'H-7',event:'E-017',at,asOf:cutoff}],expected:null }
  register(job,file,g,q)
  const read = (revision?: number) => ({alert:assignment(db,'E-017',cutoff,revision),impact:impact(db,'H-7',at,cutoff,revision)})
  const original = read()
  const ticket = prepare(job,{...b,corrects:'PREV'})
  const { candidate,comparison } = run('reviewer','inspect',{job,ticket})
  assert.deepEqual(normalize(candidate.report.batch),normalize({scope:night.scope,ownership:[shared.ownership[0]]}))
  assert.deepEqual(comparison.before,[original])
  assert.equal(original.alert.teamId,'渠道一班')
  assert.deepEqual(services(original.impact),['网上营业厅'])
  const after = comparison.after[0]
  assert.equal(after.alert.reason,'service_conflict')
  assert.equal(after.alert.teamId,null)
  assert.deepEqual(services(after.impact),['充值中心','网上营业厅'])
  assert.deepEqual(read(),original)
  assert.equal(currentRevision(db),1)
  run('publisher','publish',{job,approval:sign(ticket,job)})
  assert.deepEqual(read(),after)
  writeFileSync(file,header+'A-11,H-7,RUN,SV-35,,2026-12-31 16:00,2027-01-09 18:00,2027-01-09 18:12,A-10\n')
  register('fix',file,g,q)
  run('adapter','reuse',{job:'fix',version:1})
  const fix = run('adapter','preview',{job:'fix'})
  run('publisher','publish',{job:'fix',approval:sign(fix.ticket,'fix')})
  assert.deepEqual(read(1),original)
  assert.deepEqual(read(2),after)
  assert.equal(read().alert.teamId,'渠道一班')
  assert.deepEqual(services(read().impact),['网上营业厅'])
  assert.equal(assignment(db,'E-017',time('02:11')).reason,'service_conflict')
  assert.deepEqual(services(impact(db,'H-7',at,time('02:11'))),['充值中心','网上营业厅'])
})
