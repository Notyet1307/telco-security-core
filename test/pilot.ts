import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { currentRevision, ingest, openStore } from '../src/store.ts'
import { protect, stage } from '../src/control/authority.ts'
import { execute } from '../src/control/service.ts'
import type { Guide } from '../src/control/mapping.ts'
import type { Model } from '../src/control/model.ts'
import events from '../examples/control/events.json' with { type:'json' }
import guide from '../examples/control/a-guide.json' with { type:'json' }
import checks from '../examples/control/a-check.json' with { type:'json' }
import map from '../examples/control/a-map.json' with { type:'json' }

export const examples = (name:string) => join(import.meta.dirname,'../examples/control',name)
export const expires = () => new Date(Date.now()+3600000).toISOString()
export function pilot(t: TestContext, seed: {scope:string} | null = events, source='ledger') {
  const dir = mkdtempSync(join(tmpdir(),'ledger-'))
  const file = join(dir,'core.db')
  const db = openStore(file)
  t.after(() => { db.close(); rmSync(dir,{recursive:true,force:true}) })
  if (seed) ingest(db,seed)
  const tokens = protect(db,{ scope:seed?.scope ?? events.scope,source,task:'test' })
  function register(job='a', csv=examples('a.csv'), g:unknown=guide, expected:unknown=checks) {
    stage(db,job,csv,g as Guide,expected)
  }
  register()
  function run(who:string, op:string, args:object={}, model?:Model): any {
    return execute(db,tokens[who] ?? 'invalid',{job:'a',op,...args},model)
  }
  function prepare(job='a', mapping:unknown=map) {
    const d = run('adapter','manual',{job,map:mapping,basis:'字段释义'})
    assert.equal(d.failure,null)
    run('business','confirm',{job,revision:d.revision,basis:'核对流水及口径'})
    return run('adapter','preview',{job}).ticket
  }
  function sign(ticket:string, job='a', subset=true) {
    return run('reviewer','approve',{job,ticket,subset,expires:expires(),basis:'逐行与试算已核对'}).approval
  }
  function state() {
    return {revision:currentRevision(db),...Object.fromEntries(['fact','event','revision','receipt','release'].map(name =>
      [name+'Rows',db.prepare('SELECT * FROM '+name).all()])), consumption:db.prepare('SELECT id,consumed FROM approval').all()}
  }
  function deny(fn:()=>unknown, reason:RegExp) {
    const before = state()
    const last = Number(db.prepare('SELECT count(*) n FROM audit').get()!.n)
    assert.throws(fn,reason)
    assert.deepEqual(state(),before)
    const record = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 1').get()!
    assert.ok(Number(record.id)>last)
    assert.equal(record.decision,'deny')
    assert.match(String(record.reason),reason)
  }
  return {dir,file,db,tokens,register,run,prepare,sign,state,deny}
}
