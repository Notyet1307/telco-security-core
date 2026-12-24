import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openStore,ingest } from '../src/store.ts'
import { assignment } from '../src/assignment.ts'

const batch=JSON.parse(readFileSync(new URL('../examples/01-night.json',import.meta.url),'utf8'))
const update=JSON.parse(readFileSync(new URL('../examples/02-handover.json',import.meta.url),'utf8'))
const time=(h:string)=>'2027-01-10T'+h+':00+08:00'

test('同一排班更正用于两台主机，保留另一条业务的建议及旧版本依据',t=>{
  const db=openStore(':memory:'); t.after(()=>db.close())
  ingest(db,batch)
  const old=assignment(db,'E-017',time('02:15'))
  assert.equal(old.teamId,'渠道一班')
  ingest(db,update)
  assert.deepEqual(assignment(db,'E-017',time('02:15'),1),old)
  const lookup=(id:string,h:string)=>assignment(db,id,time(h))
  assert.equal(lookup('E-017','02:11').teamId,'渠道一班')
  const after=lookup('E-017','02:12')
  assert.equal(after.teamId,'渠道二班')
  assert.equal(after.dataRevision,2)
  assert.deepEqual(after.evidence.map(f=>f.source),['assets/A-7','roster/D-4'])
  assert.equal(lookup('E-019','02:15').teamId,'渠道二班')
  assert.equal(lookup('E-018','02:15').teamId,'计费一班')
  const expired=lookup('E-017','08:00')
  assert.equal(expired.reason,'duty_missing')
  assert.equal(expired.teamId,null)
  assert.equal(expired.serviceId,'网上营业厅')
})

test('分源接入，缺少哪段关系就明确返回，不强行指派',t=>{
  const db=openStore(':memory:');t.after(()=>db.close())
  const {scope,events,ownership,duty}=batch
  const find=()=>assignment(db,'E-017',time('02:30'))
  ingest(db,{scope,events})
  assert.equal(find().reason,'service_missing')
  ingest(db,{scope,ownership})
  assert.equal(find().reason,'duty_missing')
  ingest(db,{scope,duty})
  assert.equal(find().status,'suggested')
  ingest(db,{scope,duty:[{...duty[0],id:'D-x',teamId:'另一班',source:'duty/x'}]})
  assert.equal(find().reason,'duty_conflict')
  assert.equal(find().teamId,null)
  assert.equal(find().evidence.length,3)
})
