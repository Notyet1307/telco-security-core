import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { normalize } from '../src/adapter.ts'
import { appendInTransaction, importFile, ingest, openStore, transaction } from '../src/store.ts'
import { execute } from '../src/control/service.ts'
import { examples, pilot } from './pilot.ts'
import events from '../examples/control/events.json' with {type:'json'}
import map from '../examples/control/a-map.json' with {type:'json'}

const node = process.execPath

test('C03 创建人即使同时有审核权限也不能自批', t => {
  const {db,prepare,run,deny} = pilot(t)
  const ticket = prepare()
  db.exec(`UPDATE principal SET kind='reviewer',actions='["ReadSourceSample","CreateCandidate","ApproveCandidate"]' WHERE id='adapter'`)
  deny(()=>run('adapter','approve',{ticket,basis:'x',subset:true,expires:'2999-01-01T00:00:00Z'}),/ApproveCandidate.*拒绝/)
  assert.equal(db.prepare('SELECT count(*) n FROM approval').get()!.n,0)
})

test('C04 CLI、importFile、ingest、写事务与 SQLite 插入均不得绕过保护', t => {
  const {file,db,prepare,sign,run,deny,state} = pilot(t)
  const approval = sign(prepare())
  deny(()=>run('adapter','publish',{approval}),/PublishFacts.*拒绝/)
  deny(()=>ingest(db,events),/受保护/)
  deny(()=>importFile(file,events),/受保护/)
  deny(()=> {
    const cli = spawnSync(node,['src/ingest.ts',examples('events.json')],{env:{CORE_DB:file},encoding:'utf8'})
    assert.equal(cli.status,1)
    throw Error(cli.stderr)
  },/受保护/)
  const before = state()
  assert.throws(()=>transaction(db,'BEGIN IMMEDIATE',()=>appendInTransaction(db,normalize(events))),/发布事务/)
  assert.throws(()=>db.exec("INSERT INTO revision(imported_at) VALUES('x')"),/拒绝直接写/)
  assert.deepEqual(state(),before)
  assert.equal(db.prepare(`SELECT count(*) n FROM audit WHERE decision='deny' AND actor='legacy'`).get()!.n,3)
})

test('C04 受限进程不能直接打开私有目录中的数据库，文件所有者仍能通过审批写入', t => {
  const {dir,file,db,prepare,sign,run,state} = pilot(t)
  const approval = sign(prepare())
  const before = state()
  const probe = `const { DatabaseSync } = require('node:sqlite');
    try { const db=new DatabaseSync(process.argv[1]); db.exec("UPDATE fact SET target='x'"); process.exit(1) }
    catch(e){console.log(e.message)}`
  // Linux CI 不依赖 macOS sandbox-exec。真实 OS 拒绝在 macOS 上单独核验。
  if (process.platform === 'darwin') {
    const profile = `(version 1)(allow default)(deny file-read* file-write* (subpath ${JSON.stringify(realpathSync(dir))}))`
    const probeRun = spawnSync('/usr/bin/sandbox-exec',['-p',profile,node,'-e',probe,file],{encoding:'utf8'})
    assert.equal(probeRun.status,0,probeRun.stderr)
    assert.match(probeRun.stdout,/unable to open|permission denied|operation not permitted/i)
    t.diagnostic(probeRun.stdout.trim())
  } else {
    t.diagnostic('未运行 macOS 沙箱，核验 SQLite 只读连接')
    const reader = openStore(file,true)
    try { assert.throws(()=>reader.exec("UPDATE fact SET target='x'"),/readonly/) } finally { reader.close() }
  }
  assert.deepEqual(state(),before)
  run('publisher','publish',{approval})
  assert.equal(db.prepare('SELECT count(*) n FROM fact').get()!.n,2)
})

test('C05 C06 跨域、伪造角色、审批标志与非指定副本均被拒绝', t => {
  const {dir,file,db,tokens,run,prepare,sign,deny} = pilot(t)
  const approval = sign(prepare())
  const submit = {approval,job:'a',op:'publish'}
  deny(()=>run('other','publish',{approval}),/身份不明/)
  for (const extra of [{approved:true},{role:'publisher'},{actor:'publisher'},{scope:'other'},{policies:'permit'},{file:'other'}])
    deny(()=>run('adapter','publish',{...submit,...extra}),/未定义/)
  db.exec(`UPDATE principal SET scope='other' WHERE id='publisher'`)
  deny(()=>run('publisher','publish',{approval}),/PublishFacts.*拒绝/)
  db.exec(`UPDATE principal SET scope='sample-a' WHERE id='publisher'`)
  const copy = join(dir,'copy.db')
  copyFileSync(file,copy)
  const replica = openStore(copy)
  try {
    assert.throws(()=>execute(replica,tokens.publisher,submit),/非指定目标库/)
    assert.equal(replica.prepare('SELECT count(*) n FROM receipt').get()!.n,0)
    assert.equal(replica.prepare('SELECT decision FROM audit ORDER BY id DESC').get()!.decision,'deny')
  } finally {replica.close()}
})

test('C07 同标识替换映射、批次、预览或再修订，旧批准不能用', t => {
  const {db,prepare,sign,run,deny} = pilot(t)
  const approval = sign(prepare())
  const publish = () => run('publisher','publish',{approval})
  for (const [table,col,path] of [['confirmation','mapping','$.map.host'],['draft','content','$.report.batch.ownership[0].serviceId'],['preview','content','$.comparison.result.revision']]) {
    const prior = String(db.prepare(`SELECT ${col} value FROM ${table}`).get()!.value)
    db.prepare(`UPDATE ${table} SET ${col}=json_set(${col},?,'x')`).run(path)
    deny(publish,/不符|已变/)
    db.prepare(`UPDATE ${table} SET ${col}=?`).run(prior)
  }
  run('adapter','manual',{map,basis:'相同内容再修订'})
  deny(publish,/预览已失效/)
})

test('C08 到期、执行撤权、审核撤权与撤销均在提交时重验', t => {
  const {db,prepare,sign,run,deny} = pilot(t)
  const approval = sign(prepare())
  const publish = () => run('publisher','publish',{approval})
  db.exec(`UPDATE approval SET expires='2000-01-01T00:00:00.000Z'`)
  deny(publish,/过期/)
  db.exec(`UPDATE approval SET expires='2999-01-01T00:00:00.000Z'`)
  for (const id of ['publisher','reviewer']) {
    const grants = db.prepare('SELECT actions FROM principal WHERE id=?').get(id)!.actions
    db.prepare(`UPDATE principal SET actions='[]' WHERE id=?`).run(id)
    deny(publish,/Cedar 拒绝/)
    db.prepare('UPDATE principal SET actions=? WHERE id=?').run(grants,id)
  }
  run('reviewer','revoke',{approval})
  deny(publish,/已撤销/)
})

test('C09 另一批已发布使原批准失效，必须重新试算、审核', t => {
  const {register,prepare,sign,run,deny} = pilot(t)
  const first = sign(prepare())
  register('other')
  const other = sign(prepare('other'),'other')
  run('publisher','publish',{job:'other',approval:other})
  const stale = () => run('publisher','publish',{approval:first})
  deny(stale,/基线已变/)
  const {ticket} = run('adapter','preview')
  deny(stale,/预览已失效/)
  const receipt = run('publisher','publish',{approval:sign(ticket)})
  assert.equal(receipt.baseRevision,2)
  assert.equal(receipt.result.skipped,2)
  assert.equal(receipt.result.revision,2)
})

test('C10 策略不可加载、上下文不全、引擎异常、allow 同时诊断出错均拒绝', async t => {
  const {db,prepare,sign,run,deny} = pilot(t)
  const approval = sign(prepare())
  const publish = () => run('publisher','publish',{approval})
  const policies = db.prepare('SELECT policies FROM protection').get()!.policies
  const set = db.prepare('UPDATE protection SET policies=?')
  set.run('bad syntax')
  deny(publish,/策略或引擎/)
  set.run(policies+'permit(principal,action == Action::"PublishFacts",resource) when {context.missing};')
  deny(publish,/PublishFacts.*诊断含错误/)
  set.run(policies)
  db.exec(`UPDATE principal SET task='' WHERE id='publisher'`)
  deny(publish,/上下文/)
  db.exec(`UPDATE principal SET task='test' WHERE id='publisher'`)
  const wasm = (await import('@cedar-policy/cedar-wasm/nodejs')).default
  t.mock.method(wasm,'isAuthorized',()=>{ throw Error('engine down') })
  deny(publish,/异常/)
})

test('C11 第 2 行、成功回执及成功审计失败均整批回滚，失败留痕，可重试一次', t => {
  const {db,prepare,sign,run,deny} = pilot(t)
  const approval = sign(prepare())
  const publish = () => run('publisher','publish',{approval})
  for (const point of ["fact WHEN NEW.id='G846'",'receipt',"audit WHEN NEW.decision='allow'"]) {
    db.exec(`CREATE TRIGGER fault BEFORE INSERT ON ${point} BEGIN SELECT RAISE(ABORT,'fail'); END`)
    deny(publish,/事务异常/)
    db.exec('DROP TRIGGER fault')
  }
  assert.equal(publish().result.revision,2)
  deny(publish,/已消费/)
})

test('C11 不同进程争用同一批准，仅一次提交且拒绝方有审计', async t => {
  const {db,file,prepare,sign,tokens,state} = pilot(t)
  const approval = sign(prepare())
  const program = `import {openStore} from './src/store.ts'; import {execute} from './src/control/service.ts';
    const db=openStore(process.env.CORE_DB);try{execute(db,process.env.TEST_TOKEN,{job:'a',op:'publish',approval:${approval}});console.log('ok')}
    catch(e){console.log(e.message)}finally{db.close()}`
  const runs = await Promise.all([1,2].map(()=>promisify(execFile)(node,['--input-type=module','-e',program],{
    env:{CORE_DB:file,TEST_TOKEN:tokens.publisher},
  })))
  assert.deepEqual(runs.map(r=>r.stdout.trim()).sort(),['ok','审批不存在、已撤销或已消费'])
  assert.equal(state().revision,2)
  assert.equal(db.prepare('SELECT count(*) n FROM receipt').get()!.n,1)
  assert.deepEqual(db.prepare(`SELECT decision FROM audit WHERE operation='publish' ORDER BY id`).all().map(r=>r.decision),['allow','deny'])
})
