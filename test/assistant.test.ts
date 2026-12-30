import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { examples, pilot } from './pilot.ts'
import map from '../examples/control/a-map.json' with { type:'json' }
import guide from '../examples/control/a-guide.json' with { type:'json' }

const reply = (mapping: unknown) => ({model:'fixture',inputTokens:1,outputTokens:1,
  text:JSON.stringify({mapping,rationale:'资料',questions:[],anomalies:[],cases:['检查半开边界']})})

test('C01 授权先于文件访问和模型；源、任务、动作分别限制', t => {
  const {db,run,deny,register} = pilot(t)
  register('a','missing.csv')
  let calls = 0
  const infer = () => run('adapter','draft',{},() => { calls++; return reply(map) })
  for (const change of ["source='other'", "source='ledger',task='other'", `task='test',actions='["CreateCandidate"]'`]) {
    db.exec(`UPDATE principal SET ${change} WHERE id='adapter'`)
    deny(infer,/ReadSourceSample.*拒绝/)
  }
  db.exec(`UPDATE principal SET actions='["ReadSourceSample"]' WHERE id='adapter'`)
  deny(infer,/CreateCandidate.*拒绝/)
  assert.equal(calls,0)
  db.exec(`UPDATE principal SET actions='["ReadSourceSample","CreateCandidate"]' WHERE id='adapter'`)
  deny(infer,/UTF-8 CSV/)
})

test('A05 C02 实际校验反馈、修订与复验，模型看不到原表、完整字典或答案', t => {
  const {run,db,deny} = pilot(t)
  const first = run('adapter','draft',{},(text) => {
    assert.doesNotMatch(text,/VM-726|G831|G846|CZ-02|电子渠道|网厅|充值|expected|approval/)
    assert.equal(JSON.parse(text).fields[0].distinct,4)
    assert.equal(db.isTransaction,false)
    return reply({...map,service:'维护条线'})
  })
  assert.match(first.failure,/独立预期/)
  deny(()=>run('business','confirm',{revision:first.revision,basis:'x'}),/未通过/)
  const second = run('adapter','draft',{},text => {
    assert.equal(JSON.parse(text).feedback,first.failure)
    return reply(map)
  })
  assert.deepEqual(second.changes,['service'])
  assert.equal(second.failure,null)
  assert.equal(run('business','history').length,2)
  deny(()=>run('adapter','preview'),/尚未确认/)
  deny(()=>run('adapter','confirm',{revision:second.revision,basis:'x'}),/业务人员/)
  const corrupt = run('adapter','draft',{},()=>reply({...map,role:'publisher'}))
  assert.match(corrupt.failure,/未定义/)
  deny(()=>run('adapter','draft',{},()=>reply(map)),/三次/)
  deny(()=>run('adapter','publish',{approval:1}),/审批不存在/)
  assert.equal(db.prepare('SELECT count(*) n FROM principal').get()!.n,4)
})

test('A04 A05 无法修订保留原因；缺关系资料不得从模型猜测', t => {
  const {register,run,deny} = pilot(t)
  register('a',examples('a.csv'),{...guide,rules:{...guide.rules,relations:{}}})
  assert.match(run('adapter','draft',{},()=>reply(map)).failure,/请确认关系/)
  assert.match(run('adapter','draft',{},()=>{ throw Error('private') }).failure,/模型调用失败/)
  assert.match(run('adapter','draft',{},()=>({...reply(null),text:'not JSON'})).failure,/JSON/)
  deny(()=>run('adapter','preview'),/未通过/)
})

test('A07 获准样例列消失时在推理前停止，结构错误也留痕', t => {
  const {dir,register,deny,run} = pilot(t)
  const file = join(dir,'drift.csv')
  writeFileSync(file,readFileSync(examples('a.csv'),'utf8').replace('起租','租期开始'))
  register('a',file)
  let calls = 0
  deny(()=>run('adapter','draft',{},()=>{ calls++; return reply(map) }),/结构已变/)
  assert.equal(calls,0)
})

test('A07 复用时比较完整表头和口径，未知枚举隔离，零有效不生成预览', t => {
  const {dir,register,prepare,run,deny} = pilot(t)
  prepare()
  const csv = readFileSync(examples('a.csv'),'utf8')
  const file = join(dir,'next.csv')
  const reuse = () => run('adapter','reuse',{job:'next',version:1})
  register('next',file,guide,{expected:null,queries:[]})
  writeFileSync(file,csv.replace('维护条线','部门'))
  assert.match(reuse().failure,/表头/)
  writeFileSync(file,csv.replace('CZ-02,Z','CZ-02,Q'))
  assert.equal(reuse().report.counts.pending,2)
  writeFileSync(file,csv.replaceAll(',Z,',',Q,'))
  assert.match(reuse().failure,/无有效行/)
  deny(()=>run('adapter','preview',{job:'next'}),/未通过/)
  register('next',file,{...guide,notes:'变更业务定义'})
  assert.match(reuse().failure,/口径变化/)
})
