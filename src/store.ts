import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { normalize, iso, identifier } from './adapter.ts'
import { InputError, NotFound, type EventRecord, type InputFact, type Batch } from './types.ts'

const columns = `id, kind, subject AS "from", target AS "to",
  valid_from AS validFrom, valid_to AS validTo, recorded_at AS recordedAt,
  source, supersedes`
const eventColumns = 'id, host_id AS hostId, occurred_at AS occurredAt, source'

export function openStore(file: string, readOnly = false) {
  if (!file || file === ':memory:' && readOnly) throw new InputError('缺少本地数据库路径')
  if (file !== ':memory:' && !readOnly) mkdirSync(dirname(file),{recursive:true,mode:0o700})
  const db = new DatabaseSync(file, { readOnly })
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
    if (!readOnly) db.exec('BEGIN IMMEDIATE')
    const version = db.prepare('PRAGMA user_version').get()!.user_version
    const app=db.prepare('PRAGMA application_id').get()!.application_id
    if (version === 0 && app === 0 && !readOnly) {
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
        throw new InputError('不能在已有其他对象的库中初始化，请指定独立文件')
      db.exec(readFileSync(new URL('../migrations/001.sql', import.meta.url),'utf8'))
    } else if (app !== 0x54534331 || (version !== 1 && version !== 2)) throw new InputError('数据库结构版本不兼容')
    if (!readOnly) db.exec('COMMIT')
    return db
  } catch (e) { db.close(); throw e }
}

export function currentRevision(db:DatabaseSync): number {
  return Number(db.prepare('SELECT coalesce(max(id),0) AS rev FROM revision').get()!.rev)
}

export function transaction<T>(db:DatabaseSync, mode:'BEGIN'|'BEGIN IMMEDIATE', fn:()=>T):T {
  db.exec(mode)
  try { const result=fn(); db.exec('COMMIT'); return result }
  catch(e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e }
}

function unique<T extends {id:string}>(rows:T[], label:string):T[] {
  const seen=new Map<string,T>()
  for(const r of rows){
    const earlier=seen.get(r.id)
    if (earlier && !isDeepStrictEqual(earlier,r)) throw new InputError(label + ' ID 重用且内容不同 ' + r.id)
    seen.set(r.id,r)
  }
  return [...seen.values()]
}

// 先验证，再原子提交。重复导入完全相同的记录不会产生空版本。
export function ingest(db:DatabaseSync, raw:unknown){
  return commitBatch(db, normalize(raw))
}

export function importFile(file:string,raw:unknown){
  const batch=normalize(raw)
  const db=openStore(file)
  try { return commitBatch(db,batch) } finally { db.close() }
}

function commitBatch(db:DatabaseSync,batch:Batch){
  const result = transaction(db,'BEGIN IMMEDIATE',()=>{
    if (isProtected(db)) {
      db.prepare(`INSERT INTO audit(at,actor,operation,job,decision,reason,checks)
        VALUES(?,'legacy','ingest','','deny','受保护库拒绝旧导入入口','[]')`).run(new Date().toISOString())
      return null
    }
    return appendInTransaction(db,batch)
  })
  if (!result) throw new InputError('受保护库拒绝旧导入入口')
  return result
}

export function isProtected(db: DatabaseSync) {
  return db.prepare('PRAGMA main.user_version').get()!.user_version === 2
}

export function appendInTransaction(db: DatabaseSync, batch: Batch) {
    if (!db.isTransaction || (isProtected(db) && !db.prepare('SELECT 1 FROM release').get()))
      throw new InputError('缺少受信任发布事务')
    const owner=db.prepare('SELECT name FROM local_scope').get()
    if(owner && owner.name!==batch.scope) throw new InputError('当前库已绑定其他客户域，请为每个域指定独立文件')
    const eventById=db.prepare('SELECT '+eventColumns+' FROM event WHERE id=?')
    const factById=db.prepare('SELECT '+columns+' FROM fact WHERE id=?')
    const successor=db.prepare('SELECT id FROM fact WHERE supersedes=?')
    const events=unique(batch.events,'告警').filter(r=>{
      const old=eventById.get(r.id)
      if(old && !isDeepStrictEqual({...old},r)) throw new InputError('告警 ID 重用且内容不同 '+r.id)
      return !old
    })
    const replaced=new Set<string>()
    const facts=unique(batch.facts,'关系').filter(r=>{
      const old=factById.get(r.id)
      if(old && !isDeepStrictEqual({...old},r)) throw new InputError('关系 ID 重用且内容不同 '+r.id)
      if(old) return false
      if(r.supersedes){
        const prev=factById.get(r.supersedes)
        if(!prev || prev.kind!==r.kind || prev.from!==r.from || String(prev.recordedAt)>=r.recordedAt)
          throw new InputError('更正必须引用已提交的同类同主体记录，且获知时间更晚 '+r.id)
        if(successor.get(r.supersedes) || replaced.has(r.supersedes)) throw new InputError('该关系已有更正 '+r.supersedes)
        replaced.add(r.supersedes)
      }
      return true
    })
    if(events.length || facts.length){
      if(!owner) db.prepare('INSERT INTO local_scope(singleton,name) VALUES(1,?)').run(batch.scope)
      const rev=db.prepare('INSERT INTO revision(imported_at) VALUES(?)').run(new Date().toISOString()).lastInsertRowid
      const addEvent=db.prepare('INSERT INTO event(id,host_id,occurred_at,source,revision) VALUES(?,?,?,?,?)')
      const addFact=db.prepare(`INSERT INTO fact(id,kind,subject,target,valid_from,valid_to,recorded_at,source,supersedes,revision)
        VALUES(?,?,?,?,?,?,?,?,?,?)`)
      for(const r of events) addEvent.run(r.id,r.hostId,r.occurredAt,r.source,rev)
      for(const f of facts) addFact.run(f.id,f.kind,f.from,f.to,f.validFrom,f.validTo,f.recordedAt,f.source,f.supersedes,rev)
    }
    return {scope:batch.scope,revision:currentRevision(db),addedEvents:events.length,addedFacts:facts.length,
      skipped:batch.events.length+batch.facts.length-events.length-facts.length}
}

function readSnapshot<T>(db:DatabaseSync, requested:number|undefined, read:(scope:string, revision:number)=>T) {
  return transaction(db,'BEGIN',()=>{
    const latest=currentRevision(db)
    if(latest===0) throw new NotFound('请先导入告警及关系')
    const revision=requested??latest
    if(!Number.isSafeInteger(revision) || revision<1 || revision>latest) throw new InputError('数据版本不存在')
    const scope=String(db.prepare('SELECT name FROM local_scope').get()!.name)
    return read(scope,revision)
  })
}

// 原行和更正受同一版本和截止时间限制。先整条替换，再由场景指定有效时点。
function visibleFacts(db:DatabaseSync, host:string, revision:number, asOf:string) {
  const active=db.prepare(`SELECT ${columns} FROM fact f
    WHERE f.kind=? AND f.subject=? AND f.revision<=? AND f.recorded_at<=?
    AND NOT EXISTS (SELECT 1 FROM fact c WHERE c.supersedes=f.id AND c.revision<=? AND c.recorded_at<=?)`)
  const factsFor=(kind:InputFact['kind'],subject:string)=>
    active.all(kind,subject,revision,asOf,revision,asOf).map(r=>({...r})) as unknown as InputFact[]
  const ownership=factsFor('host_service',host)
  const services=new Set(ownership.map(r=>r.to))
  return ownership.concat([...services].flatMap(s=>factsFor('service_duty',s)))
}

export function readHostContext(db:DatabaseSync, host:string, cutoff:string, requested?:number) {
  identifier(host,'主机标识')
  const asOf=iso(cutoff)
  return readSnapshot(db,requested,(scope,revision)=>({
    scope,revision,host,asOf,facts:visibleFacts(db,host,revision,asOf)
  }))
}

export function readContext(db:DatabaseSync, eventId:string, at:string, requested?:number){
  const asOf=iso(at)
  identifier(eventId,'告警编号')
  return readSnapshot(db,requested,(scope,revision)=>{
    const found=db.prepare('SELECT '+eventColumns+' FROM event WHERE id=? AND revision<=?').get(eventId,revision)
    if(!found) throw new NotFound('所选版本没有这条告警')
    const event={...found} as unknown as EventRecord
    if(asOf<event.occurredAt) throw new InputError('查询时间早于告警发生时间')
    return {scope,revision,event,asOf,facts:visibleFacts(db,event.hostId,revision,asOf)}
  })
}
