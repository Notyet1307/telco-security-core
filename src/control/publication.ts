import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { identifier, iso, normalize } from '../adapter.ts'
import { assignment } from '../assignment.ts'
import { impact } from '../impact.ts'
import { appendInTransaction, currentRevision, ingest, openStore } from '../store.ts'
import { NotFound } from '../types.ts'
import { digest, now, type Access } from './authority.ts'
import { candidate } from './draft.ts'
import { check } from './mapping.ts'

type Query = { host: string, event?: string, at: string, asOf: string }

function evaluate(db: DatabaseSync, queries: Query[]) {
  return queries.map(({ host, event, at, asOf }) => {
    identifier(host,'预览主机')
    iso(at); iso(asOf)
    let alert = null
    if (event !== undefined) {
      try { alert = assignment(db,event,asOf) }
      catch (e) {
        if (!(e instanceof NotFound)) throw e
        alert = { gap:e.message }
      }
    }
    return { alert, impact: currentRevision(db) ? impact(db,host,at,asOf) : { gap:'空基线', services:[] } }
  })
}

// 调用方已固定同域快照。只复制事实与版本，不复制凭据、审批、策略或发布能力。
function simulate(db: DatabaseSync, d: ReturnType<typeof candidate>, queries: Query[]) {
  check(Array.isArray(queries) && queries.length, '须指定对照查询')
  const hosts = new Set(queries.map(q => q.host))
  check(d.report.batch.ownership.every(r => hosts.has(r.hostId)), '须覆盖本批每台主机')
  const copy = openStore(':memory:')
  try {
    for (const name of ['local_scope','revision','event','fact']) {
      const rows = db.prepare(`SELECT * FROM ${name}`).all()
      if (!rows.length) continue
      const insert = copy.prepare(`INSERT INTO ${name} VALUES(${Object.keys(rows[0]).map(() => '?').join(',')})`)
      for (const row of rows) insert.run(...Object.values(row))
    }
    const baseRevision = currentRevision(copy)
    const before = evaluate(copy,queries)
    const result = ingest(copy,d.report.batch)
    const after = evaluate(copy,queries)
    return { baseRevision, queries, before, result, after }
  } finally { copy.close() }
}

export function preview(db: DatabaseSync, a: Access) {
  a.require('ReadSourceSample')
  a.require('CreateCandidate')
  check(!db.prepare('SELECT 1 FROM receipt WHERE job=?').get(a.job.id), '该批已提交')
  const d = candidate(db,a)
  check(d.creator === a.actor.id, '仅创建者申请试算')
  const comparison = simulate(db,d,JSON.parse(a.job.checks).queries)
  const content = JSON.stringify({ nonce:randomUUID(), candidate:d, comparison })
  const ticket = digest(content)
  db.prepare('INSERT INTO preview VALUES(?,?,?)').run(ticket,a.job.id,content)
  db.prepare('UPDATE job SET preview=? WHERE id=?').run(ticket,a.job.id)
  // 适配角色不具有查询既有告警、班组和业务关系的权限。
  return { ticket, revision:d.revision, isolated:d.report.counts.pending + d.report.counts.error }
}

function snapshot(db: DatabaseSync, a: Access, ticket: string) {
  check(ticket && ticket === a.job.preview, '预览已失效，请重新预览和审批')
  const row = db.prepare('SELECT content FROM preview WHERE ticket=? AND job=?').get(ticket,a.job.id)
  check(row && digest(String(row.content)) === ticket, '预览内容已变')
  const view = JSON.parse(String(row.content)) as {candidate:ReturnType<typeof candidate>, comparison:ReturnType<typeof simulate>}
  check(isDeepStrictEqual(view.candidate,candidate(db,a)), '候选或映射内容已变')
  check(isDeepStrictEqual(view.comparison.queries,JSON.parse(a.job.checks).queries), '对照查询已变')
  check(view.comparison.baseRevision === currentRevision(db), '基线已变，请重新预览和审批')
  return view
}

export function inspect(db: DatabaseSync, a: Access, ticket: string) {
  a.require('ReadSourceSample')
  const creator = db.prepare('SELECT creator FROM draft WHERE id=?').get(a.job.draft)
  check(creator, '修订不存在')
  a.require('ApproveCandidate',String(creator.creator))
  return snapshot(db,a,ticket)
}

export type Approval = { ticket: string, basis: string, subset: boolean, expires: string }
export function approve(db: DatabaseSync, a: Access, request: Approval) {
  const { ticket,basis,subset } = request
  const { candidate:d } = inspect(db,a,ticket)
  const { pending,error } = d.report.counts
  check(typeof subset === 'boolean' && (!(pending + error) || subset), '须明确批准已披露的有效子集')
  const expires = iso(request.expires)
  const approved = now()
  check(expires > approved, '审批已过期')
  const approval = db.prepare(`INSERT INTO approval(ticket,reviewer,basis,subset,approved,expires) VALUES(?,?,?,?,?,?)`)
    .run(ticket,a.actor.id,identifier(basis,'审核依据'),Number(subset),approved,expires).lastInsertRowid
  return { approval,ticket,approved,expires }
}

type Signed = {id:number, ticket:string, reviewer:string, basis:string, subset:number,
  approved:string, expires:string, consumed:string | null, revoked:string | null}
function signed(db: DatabaseSync, a: Access, id: number) {
  check(Number.isSafeInteger(id), '无效审批编号')
  const approval = db.prepare(`SELECT approval.* FROM approval JOIN preview USING(ticket)
    WHERE approval.id=? AND preview.job=?`).get(id,a.job.id) as Signed
  check(approval && !approval.revoked && !approval.consumed, '审批不存在、已撤销或已消费')
  return approval
}

export function revoke(db: DatabaseSync, a: Access, id: number) {
  const approval = signed(db,a,id)
  inspect(db,a,approval.ticket)
  check(approval.reviewer === a.actor.id, '仅审核人可撤销')
  db.prepare('UPDATE approval SET revoked=? WHERE id=?').run(now(),id)
  return { revoked:id }
}

export function publish(db: DatabaseSync, a: Access, id: number) {
  const approval = signed(db,a,id)
  const { candidate:d, comparison } = snapshot(db,a,approval.ticket)
  check(d.report.batch.scope === a.realm.scope, '跨客户域')
  const { pending,error } = d.report.counts
  check(!(pending + error) || approval.subset === 1, '子集未获批准')
  check(approval.reviewer !== d.creator && approval.reviewer !== a.actor.id, '审批不独立')
  a.require('ApproveCandidate',d.creator,approval.reviewer)
  a.require('PublishFacts',d.creator,undefined,approval.id)
  const batch = normalize(d.report.batch)
  check(!batch.events.length && batch.facts.every(f => f.kind === 'host_service'), '仅允许承载关系')
  const at = now()
  check(approval.approved <= at && approval.expires > at, '审批已过期或未生效')
  db.prepare('INSERT INTO release VALUES(?)').run(id)
  const result = appendInTransaction(db,batch)
  db.prepare('DELETE FROM release WHERE approval=?').run(id)
  check(isDeepStrictEqual(comparison.result,result), '实际增量与预览不符')
  check(db.prepare(`UPDATE approval SET consumed=? WHERE id=? AND consumed IS NULL AND revoked IS NULL AND expires>?`)
    .run(at,id,now()).changes === 1, '审批已失效')
  const receipt = { approval:id, ticket:approval.ticket, job:d.job, revision:d.revision, mapping:d.version,
    baseRevision:comparison.baseRevision, reviewer:approval.reviewer, basis:approval.basis,
    executor:a.actor.id, at, policyVersion:a.policyVersion, decisions:a.decisions, result }
  db.prepare('INSERT INTO receipt VALUES(?,?,?,?)').run(id,d.job,result.revision,JSON.stringify(receipt))
  return receipt
}

export function trace(db: DatabaseSync, a: Access) {
  a.require('ReadSourceSample')
  const row = db.prepare(`SELECT receipt.content AS receipt, preview.content AS preview, approval.*
    FROM receipt JOIN approval ON approval.id=receipt.approval JOIN preview USING(ticket) WHERE receipt.job=?`).get(a.job.id)
  check(row, '尚无成功回执')
  const { receipt, preview, ...approval } = row
  const view = JSON.parse(String(preview))
  a.require('ApproveCandidate',view.candidate.creator)
  return { receipt:JSON.parse(String(receipt)), approval, ...view }
}
