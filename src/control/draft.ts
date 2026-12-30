import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { identifier } from '../adapter.ts'
import { InputError } from '../types.ts'
import { authorized, digest, now, type Access, type Realm } from './authority.ts'
import { check, convert, exact, profile, table, verifyExpected, type Guide, type Mapping } from './mapping.ts'
import { answer, prompt, type Model } from './model.ts'

type Config = { realm: Realm, guide: Guide, header: string[], map: Mapping }
type Draft = {
  config: Config, report: ReturnType<typeof convert> | null, failure: string | null,
  reuse: number | null, fileDigest: string, feedback: string | null,
}
type Confirmation = { version: number, signer: string, confirmed: string, basis: string, mapping: string }
export type DraftRequest = { op: 'draft', job: string } | { op: 'manual', job: string, map: Mapping, basis: string }
  | { op: 'reuse', job: string, version: number }

function confirmation(db: DatabaseSync, version: number) {
  const record = db.prepare('SELECT * FROM confirmation WHERE version=?').get(version) as Confirmation
  check(record, '映射尚未确认')
  return { ...record, mapping: JSON.parse(record.mapping) as Config }
}

export function history(db: DatabaseSync, a: Access) {
  a.require('ReadSourceSample')
  a.require('CreateCandidate')
  return db.prepare('SELECT * FROM draft WHERE job=? ORDER BY id').all(a.job.id)
    .map(row => ({ ...row, content: JSON.parse(String(row.content)) }))
}

export function draft(db: DatabaseSync, token: string, req: DraftRequest, model?: Model) {
  const { op, job } = req
  const guard = (a: Access) => {
    a.require('ReadSourceSample')
    a.require('CreateCandidate')
    check(a.actor.kind === 'adapter', '仅适配者起草')
    check(!db.prepare('SELECT 1 FROM receipt WHERE job=?').get(job), '该批已提交')
  }
  const start = authorized(db,token,op,job,a => {
    guard(a)
    exact(req, ['op','job',...({ draft:[], manual:['map','basis'], reuse:['version'] }[op])], '请求')
    if (op === 'manual') identifier(req.basis,'人工介入依据')
    const previous = db.prepare('SELECT content FROM draft WHERE job=? ORDER BY id DESC LIMIT 1').get(job)
    const old: Draft | null = previous ? JSON.parse(String(previous.content)) : null
    const reuse = op === 'reuse' ? confirmation(db,req.version) : null
    return { job:a.job, realm:a.realm, old, reuse, actor:a.actor.id }
  })
  const guide: Guide = JSON.parse(start.job.guide)
  const validate = (a: Access) => {
    guard(a)
    check(start.job.generation === a.job.generation && start.job.draft === a.job.draft &&
      start.actor === a.actor.id && isDeepStrictEqual(a.realm,start.realm), '起草期间资料或身份已变，请重试')
  }
  const feedback = start.old?.failure ?? null
  let bytes: Buffer, input: ReturnType<typeof table>, fields: ReturnType<typeof profile>
  let modelInput: string | null = null
  try {
    bytes = readFileSync(start.job.file)
    input = table(bytes, guide.rules.delimiter)
    fields = profile(input,guide.sampleColumns)
    if (op === 'draft') modelInput = prompt(input,guide,feedback)
  } catch (e) {
    return authorized(db, token, op, job, a => {
      validate(a)
      if (e instanceof InputError) throw e
      throw new InputError('无法读取 UTF-8 CSV 或表格结构错误，整批停止')
    })
  }
  let map = op === 'manual' ? req.map : start.reuse?.mapping.map ?? null
  let response: ReturnType<Model> | null = null
  let failure: string | null = null, report: Draft['report'] = null
  const started = Date.now()
  if (modelInput !== null) {
    authorized(db,token,'infer',job,a => {
      validate(a)
      check(model, '未启用模型通道')
      check(db.prepare('UPDATE job SET calls=calls+1 WHERE id=? AND calls<3').run(job).changes === 1,
        '已达三次模型调用上限，请人工核实')
    })
    try {
      response = model!(modelInput)
      map = answer(response.text).mapping
    } catch (e) { failure = e instanceof InputError ? e.message : '模型调用失败或未返回合法 JSON' }
  }
  const config = { realm:start.realm, guide, header:input.header, map }
  if (!failure) {
    try {
      if (start.reuse) check(isDeepStrictEqual(start.reuse.mapping, config), '表头或口径变化，请重新确认映射')
      check(map, '缺少映射，请核实模型所列问题与业务口径')
      report = convert(input,start.realm.scope,start.realm.source,guide.rules,map)
      verifyExpected(report,JSON.parse(start.job.checks).expected)
      check(report.counts.accepted, '无有效行，不能发布')
    } catch (e) { failure = e instanceof InputError ? e.message : '配置或独立预期无效' }
  }
  const keys = new Set([...Object.keys(start.old?.config.map ?? {}),...Object.keys(map ?? {})])
  const changes = [...keys].filter(key => !isDeepStrictEqual(
    start.old?.config.map?.[key as keyof Mapping],map?.[key as keyof Mapping]))
  const content = { config, report, failure, reuse:start.reuse?.version ?? null, fileDigest:digest(bytes),
    fields, feedback, changes, modelInput, response, elapsedMs:Date.now()-started, basis:op === 'manual' ? req.basis : null }
  return authorized(db,token,'save',job,a => {
    validate(a)
    const revision = db.prepare('INSERT INTO draft(job,generation,creator,created,content) VALUES(?,?,?,?,?)')
      .run(job,a.job.generation,a.actor.id,now(),JSON.stringify(content)).lastInsertRowid
    db.prepare('UPDATE job SET draft=?,preview=NULL WHERE id=?').run(revision,job)
    return { revision, ...content }
  })
}

function current(db: DatabaseSync, a: Access) {
  const row = db.prepare('SELECT * FROM draft WHERE id=? AND job=? AND generation=?')
    .get(a.job.draft,a.job.id,a.job.generation)
  check(row, '需要当前修订')
  const d: Draft = JSON.parse(String(row.content))
  check(!d.failure && d.report?.counts.accepted, '修订未通过验证')
  check(isDeepStrictEqual(d.config.realm,a.realm) && isDeepStrictEqual(d.config.guide,JSON.parse(a.job.guide)), '口径或域已变')
  return { revision:Number(row.id), creator:String(row.creator), config:d.config, report:d.report,
    fileDigest:d.fileDigest, version:d.reuse ?? Number(row.id) }
}

export function confirm(db: DatabaseSync, a: Access, revision: number, basis: string) {
  a.require('ReadSourceSample')
  a.require('CreateCandidate')
  check(a.actor.kind === 'business', '须由业务人员确认口径')
  const d = current(db,a)
  check(d.revision === revision && d.version === revision, '非当前新映射')
  db.prepare('INSERT INTO confirmation VALUES(?,?,?,?,?)')
    .run(revision,a.actor.id,now(),identifier(basis,'确认依据'),JSON.stringify(d.config))
  return confirmation(db,revision)
}

export function candidate(db: DatabaseSync, a: Access) {
  const d = current(db,a)
  const confirmed = confirmation(db,d.version)
  check(isDeepStrictEqual(confirmed.mapping,d.config), '已确认映射与候选不符')
  verifyExpected(d.report,JSON.parse(a.job.checks).expected)
  return { ...d, confirmed, job:a.job.id, generation:a.job.generation }
}
