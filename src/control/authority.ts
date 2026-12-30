import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { identifier } from '../adapter.ts'
import { isProtected, transaction } from '../store.ts'
import { InputError } from '../types.ts'
import { check, exact, type Guide } from './mapping.ts'

const cedar = await import('@cedar-policy/cedar-wasm/nodejs').then(module => module.default).catch(() => null)
const read = 'ReadSourceSample', create = 'CreateCandidate', approve = 'ApproveCandidate', publish = 'PublishFacts'
type Action = typeof read | typeof create | typeof approve | typeof publish
const grants = { adapter: [read, create], business: [read, create], reviewer: [read, approve], publisher: [publish] }
const policy = `
permit(principal, action == Action::"ReadSourceSample", resource) when { context.granted };
permit(principal, action == Action::"CreateCandidate", resource) when { context.granted };
permit(principal, action == Action::"ApproveCandidate", resource) when {
  context.granted && principal != context.creator && context.kind == "reviewer"
};
permit(principal, action == Action::"PublishFacts", resource) when {
  context.granted && context.kind == "publisher" && context.approved
};
forbid(principal, action, resource) unless {
  context.scope == context.domain && context.source == context.ledger && context.task == context.assignment
};`

export const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')
export const now = () => new Date().toISOString()
export type Realm = {scope: string, source: string, task: string}
type Protection = Realm & { target: string, policies: string, policy_version: string }
type Actor = Realm & { id: string, kind: string, actions: string }
export type Job = {id: string, generation: string, file: string, guide: string, checks: string,
  draft: number | null, preview: string | null}

// 仅由文件所有者在隔离环境调用。密钥只交付一次，不作为请求字段，也不进日志。
export function protect(db: DatabaseSync, realm: Realm) {
  const schema = readFileSync(new URL('../../migrations/002-protected.sql', import.meta.url), 'utf8')
  const target = realpathSync(db.location()!)
  return transaction(db, 'BEGIN IMMEDIATE', () => {
    check(!isProtected(db), '已启用保护')
    const { scope, source, task } = realm
    for (const value of [scope,source,task]) identifier(value, '授权上下文')
    const owner = db.prepare('SELECT name FROM local_scope').get()
    check(!owner || owner.name === scope, '客户域不符')
    db.exec(schema)
    db.prepare('INSERT INTO protection VALUES(1,?,?,?,?,?,?)').run(target,scope,source,task,'pilot/1',policy)
    return Object.fromEntries(Object.entries(grants).map(([kind, actions]) => {
      const token = randomBytes(32).toString('hex')
      db.prepare('INSERT INTO principal VALUES(?,?,?,?,?,?,?)').run(kind,digest(token),kind,scope,source,task,JSON.stringify(actions))
      return [kind, token]
    }))
  })
}

export function stage(db: DatabaseSync, id: string, file: string, guide: Guide, checks: unknown) {
  identifier(id, '批次')
  exact(guide, ['rules','notes','sampleColumns'], '资料')
  exact(checks, ['expected','queries'], '独立验证')
  transaction(db, 'BEGIN IMMEDIATE', () => {
    check(isProtected(db), '未启用保护')
    check(!db.prepare('SELECT 1 FROM receipt WHERE job=?').get(id), '该批已提交')
    db.prepare(`INSERT INTO job(id,file,guide,checks,generation) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET file=excluded.file, guide=excluded.guide, checks=excluded.checks,
      generation=excluded.generation, draft=NULL, preview=NULL`)
      .run(id,file,JSON.stringify(guide),JSON.stringify(checks),randomUUID())
  })
}

function getActor(db: DatabaseSync, column: 'credential' | 'id', value: string) {
  const actor = db.prepare(`SELECT id,kind,scope,source,task,actions FROM principal WHERE ${column}=?`).get(value)
  check(actor, '身份不明或已撤权')
  return actor as Actor
}

export type Access = {
  realm: Realm, actor: Actor, job: Job, policyVersion: string, decisions: string[],
  require: (action: Action, creator?: string, reviewer?: string, approvalId?: number) => void,
}

// 每次重新取得策略与主体，授权、业务状态和成功审计共享一把写锁。失败记录在回滚后落盘。
export function authorized<T>(db: DatabaseSync, token: string, op: string, id: string, run: (access: Access) => T): T {
  let who = 'unknown'
  const decisions: string[] = []
  function audit(decision: string, reason: string) {
    db.prepare(`INSERT INTO audit(at,actor,operation,job,decision,reason,checks) VALUES(?,?,?,?,?,?,?)`)
      .run(now(),who,op,id,decision,reason,JSON.stringify(decisions))
  }
  check(isProtected(db), '请先显式启用保护')
  const target = realpathSync(db.location()!)
  try {
    return transaction(db, 'BEGIN IMMEDIATE', () => {
      const actor = getActor(db,'credential',digest(token))
      who = actor.id
      const p = db.prepare('SELECT * FROM protection').get() as Protection
      check(p && p.target === target, '非指定目标库')
      const job = db.prepare('SELECT * FROM job WHERE id=?').get(id) as Job
      check(job, '批次未登记')
      const { scope, source, task } = p
      const require: Access['require'] = (action, creator, reviewer, approvalId) => {
        const subject = reviewer ? getActor(db,'id',reviewer) : actor
        for (const k of [p.policy_version,scope,source,task,subject.scope,subject.source,subject.task,subject.kind,subject.id])
          identifier(k, 'Cedar 授权上下文')
        const actions = JSON.parse(subject.actions)
        check(Array.isArray(actions), '授权上下文不全')
        const granted = actions.includes(action)
        const principal = { type: 'Principal', id: subject.id }
        check(cedar, 'Cedar 引擎不可用')
        const answer = cedar.isAuthorized({ principal, action: {type:'Action', id:action}, resource: {type:'Job', id},
          policies: {staticPolicies:p.policies}, entities: [], context: {
            granted, kind:subject.kind, scope,source,task, domain:subject.scope,ledger:subject.source,assignment:subject.task,
            creator: { __entity: {type:'Principal',id:creator ?? subject.id} }, approved: !!approvalId,
          } })
        const label = `${p.policy_version}:${subject.id}:${action}`
        check(answer.type === 'success', `${label} Cedar 策略或引擎错误`)
        const { decision, diagnostics } = answer.response
        check(Array.isArray(diagnostics.errors) && !diagnostics.errors.length, `${label} Cedar 诊断含错误`)
        check(Array.isArray(diagnostics.reason) && (decision !== 'allow' || diagnostics.reason.length), `${label} Cedar 无决定依据`)
        decisions.push(`${label}:${decision}:${diagnostics.reason.join(',')}`)
        check(decision === 'allow' && granted && scope === subject.scope && source === subject.source && task === subject.task,
          `${label} Cedar 拒绝`)
        if (action === approve) check(subject.kind === 'reviewer' && creator && creator !== subject.id, '禁止自批')
        if (action === publish) check(actor.kind === 'publisher' && approvalId, '仅发布服务可提交已批准批次')
      }
      const result = run({ realm:{scope,source,task}, actor, job, require, policyVersion:p.policy_version, decisions })
      check(decisions.length && !(result instanceof Promise), '未执行同步授权')
      audit('allow','已授权并完成该操作')
      return result
    })
  } catch (e) {
    const reason = e instanceof InputError ? e.message : '策略、请求或事务异常，未提交'
    audit('deny',reason)
    throw new InputError(reason)
  }
}
