import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import map from '../examples/control/a-map.json' with {type:'json'}
import second from '../examples/control/b-map.json' with {type:'json'}

for (const name of ['a','b']) test(`CLI ${name} 独立目录、凭据分离、预览、拒绝、审批、发布和回查`, t => {
  const cwd = mkdtempSync(join(tmpdir(),'pilot-cli-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const root = join(import.meta.dirname,'..')
  const example = (file:string) => join(root,'examples/control',file)
  function node(entry: string, args: string[], input = '', fd?: number, denied?: RegExp) {
    const run = spawnSync(process.execPath,[join(root,'src',entry),...args],{
      cwd, input, env:{CORE_DB:join(cwd,'pilot.db')},encoding:'utf8',stdio:['pipe','pipe','pipe',fd ?? 'ignore'],
    })
    if (denied) {
      assert.equal(run.status,1)
      assert.match(run.stderr,denied)
      return
    }
    assert.equal(run.status,0,run.stderr)
    return JSON.parse(run.stdout)
  }
  if (name === 'a') node('ingest.ts',[example('events.json')])
  node('control/admin.ts',['protect','sample-'+name,'ledger','trial','keys'])
  const batches = name === 'a' ? ['a'] : ['b','b-delta']
  for (const job of batches) {
    node('control/admin.ts',['stage',job,example(job+'.csv'),example(name+'-guide.json'),example(name+'-check.json')])
    function send(role:string, op:string, args:object={}, denied?:RegExp) {
      const fd = openSync(join(cwd,'keys',role),'r')
      try { return node('control/cli.ts',[],JSON.stringify({op,job,...args}),fd,denied) }
      finally { closeSync(fd) }
    }
    const d = job === 'b-delta' ? send('adapter','reuse',{version:1}) :
      send('adapter','manual',{map:name==='a'?map:second,basis:'断网复跑已知合成映射'})
    assert.equal(d.failure,null)
    if (job === name) send('business','confirm',{revision:d.revision,basis:'已核对标识、码表与时间口径'})
    const {ticket} = send('adapter','preview')
    const view = send('reviewer','inspect',{ticket})
    const {approval} = send('reviewer','approve',{ticket,subset:name==='a',basis:'已核对名单及差异',expires:'2999-01-01T00:00:00Z'})
    send('adapter','publish',{approval},/Cedar 拒绝/)
    const receipt = send('publisher','publish',{approval})
    assert.deepEqual(receipt.result,view.comparison.result)
    assert.deepEqual(send('reviewer','trace').receipt,receipt)
    send('publisher','publish',{approval},/已消费/)
    assert.equal(receipt.result.revision,job==='b'?1:2)
    if (name === 'a') {
      const query = node('query.ts',['alert','2027-01-10T02:15:00+08:00'])
      assert.equal(query.reason,'duty_missing')
      assert.deepEqual(query,view.comparison.after[1].alert)
    }
    const counts = view.comparison.after.map((v:{impact:{services:unknown[]}})=>v.impact.services.length)
    assert.deepEqual(counts,job==='a'?[1,2]:job==='b'?[1,1]:[2,1])
    t.diagnostic(`${job}: ${receipt.baseRevision} → ${receipt.result.revision}，新增 ${receipt.result.addedFacts}，影响 ${counts}`)
  }
})
