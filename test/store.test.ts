import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore,ingest,readContext,currentRevision,importFile} from '../src/store.ts'
import {iso} from '../src/adapter.ts'
const batch = JSON.parse(readFileSync(new URL('../examples/01-night.json',import.meta.url),'utf8'))
const handover = JSON.parse(readFileSync(new URL('../examples/02-handover.json',import.meta.url),'utf8'))
const at = '2027-01-10T02:15:00+08:00'

test('落盘，重启后只读查询，重复导入保持原版本',t=>{
 const dir=mkdtempSync(join(tmpdir(),'core-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'ops.db')
 const db=openStore(file)
 assert.deepEqual(ingest(db,batch),{scope:batch.scope,revision:1,addedEvents:3,addedFacts:5,skipped:0})
 assert.equal(ingest(db,batch).skipped,8)
 assert.equal(currentRevision(db),1)
 db.close()
 const ro=openStore(file,true)
 t.after(()=>ro.close())
 assert.equal(readContext(ro,'E-017',at).event.hostId,'H-7')
 assert.throws(()=>ro.exec('DELETE FROM event'),/readonly/)
})

test('跨域、ID 重用、批内重复冲突均整批拒绝',t=>{
 const db=openStore(':memory:'); t.after(()=>db.close())
 ingest(db,batch)
 assert.throws(()=>ingest(db,{...batch,scope:'other'}),/客户域/)
 const c={...batch.events[0],id:'new'}
 assert.throws(()=>ingest(db,{scope:batch.scope,events:[c,{...c,hostId:'x'}]}),/重用/)
 assert.throws(()=>ingest(db,{...batch,events:[c],duty:[{...batch.duty[0],teamId:'x'}]}),/重用/)
 assert.equal(currentRevision(db),1)
 assert.throws(()=>readContext(db,'new',at),/没有这条/)
})

test('版本选择和迟到更正分别生效',t=>{
 const db=openStore(':memory:');t.after(()=>db.close())
 ingest(db,batch);ingest(db,handover)
 assert.equal(ingest(db,handover).skipped,2)
 const ids=(a:string,v?:number)=>readContext(db,'E-017',a,v).facts.map(r=>r.id).sort()
 assert.deepEqual(ids(at,1),['A-7','D-1'])
 assert.deepEqual(ids('2027-01-10T02:11:59+08:00'),['A-7','D-1'])
 assert.deepEqual(ids(at,2),['A-7','D-3','D-4'])
 assert.throws(()=>readContext(db,'E-017',at,3),/版本/)
 assert.throws(()=>readContext(db,'E-017','2027-01-09T10:00:00Z'),/早于/)
})

test('拒绝未知字段、无效区间、时区不明和无依据的更正',t=>{
 const db=openStore(':memory:');t.after(()=>db.close())
 assert.throws(()=>ingest(db,{...batch,other:true}),/未定义/)
 assert.throws(()=>ingest(db,handover),/更正/)
 assert.throws(()=>ingest(db,{...batch,duty:[{...batch.duty[0],validTo:batch.duty[0].validFrom}]}),/晚于/)
 assert.equal(currentRevision(db),0)
 for (const bad of ['2027-02-29T00:02:30Z','2027-01-10T02:11:00','2027-01-10T02:11:00+14:01']) assert.throws(()=>iso(bad))
 assert.equal(iso('2027-01-10T02:15:00+08:00'),'2027-01-09T18:15:00.000Z')
})

test('拒绝误指其他应用的库，不改写原始字节；空批次不新建文件',t=>{
 const dir=mkdtempSync(join(tmpdir(),'core-legacy-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'existing.db')
 assert.throws(()=>importFile(file,{scope:'x'}),/批次为空/)
 assert.equal(existsSync(file),false)
 for (const version of [0,1]) {
   const other=new DatabaseSync(file)
   other.exec('CREATE TABLE IF NOT EXISTS legacy_entries(id TEXT); PRAGMA user_version='+version)
   other.close()
   const before=readFileSync(file)
   assert.throws(()=>importFile(file,batch),/其他对象|不兼容/)
   assert.throws(()=>openStore(file,true),/不兼容/)
   assert.deepEqual(readFileSync(file),before)
 }
})
