import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ingest,openStore,currentRevision} from '../src/store.ts'
import {localApi} from '../src/http.ts'
import {assignment} from '../src/assignment.ts'
const batch=JSON.parse(readFileSync(new URL('../examples/01-night.json',import.meta.url),'utf8'))
const extra=JSON.parse(readFileSync(new URL('../examples/02-handover.json',import.meta.url),'utf8'))
const at='2027-01-10T02:15:00+08:00'

test('只读 API 与命令行共用决策，写入更正后无需重启，回查旧版本仍一致',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'core-http-'))
  const file=join(dir,'local.db')
  const db=openStore(file)
  ingest(db,batch)
  const reader=openStore(file,true)
  const api=localApi(reader)
  t.after(async()=>{
    api.close()
    await once(api,'close')
    reader.close()
    db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  const addr=api.address()
  if(!addr||typeof addr==='string')throw new Error('服务未启动')
  const url='http://127.0.0.1:'+addr.port+'/v1/assignment'
  const query=url+'?'+new URLSearchParams({event:'E-017',at})
  const original=await (await fetch(query)).json()
  assert.deepEqual(original,assignment(db,'E-017',at))
  ingest(db,extra)
  assert.deepEqual(await (await fetch(query+'&revision=1')).json(),original)
  assert.deepEqual(await (await fetch(query)).json(),assignment(db,'E-017',at))
  assert.equal((await fetch(query,{method:'POST'})).status,405)
  assert.equal((await fetch(query+'&event=E-018')).status,400)
  assert.equal((await fetch(query+'&scope=other')).status,400)
  assert.equal((await fetch(query+'&revision=0')).status,400)
  assert.equal((await fetch(query.replace('E-017','unknown'))).status,404)
  assert.equal((await fetch(url)).status,400)
  assert.equal(currentRevision(db),2)
})
