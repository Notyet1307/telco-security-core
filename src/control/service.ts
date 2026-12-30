import type { DatabaseSync } from 'node:sqlite'
import { InputError } from '../types.ts'
import { authorized } from './authority.ts'
import { confirm, draft, history, type DraftRequest } from './draft.ts'
import { exact } from './mapping.ts'
import type { Model } from './model.ts'
import { approve, inspect, preview, publish, revoke, trace, type Approval } from './publication.ts'

type Request = DraftRequest | {job:string, op:'confirm', revision:number, basis:string}
  | {job:string, op:'history'|'preview'|'trace'} | {job:string, op:'inspect', ticket:string}
  | ({job:string, op:'approve'} & Approval) | {job:string, op:'publish'|'revoke', approval:number}

export function execute(db: DatabaseSync, token: string, request: unknown, model?: Model) {
  const req = request as Request
  const op = typeof req?.op === 'string' ? req.op : ''
  const job = typeof req?.job === 'string' ? req.job : ''
  if (job && (req.op === 'draft' || req.op === 'manual' || req.op === 'reuse')) return draft(db,token,req,model)
  return authorized(db,token,op,job,a => {
    const fields = (...keys: string[]) => exact(req,['op','job',...keys],'请求')
    switch (req.op) {
      case 'history': fields(); return history(db,a)
      case 'confirm': fields('revision','basis'); return confirm(db,a,req.revision,req.basis)
      case 'preview': fields(); return preview(db,a)
      case 'inspect': fields('ticket'); return inspect(db,a,req.ticket)
      case 'approve': fields('ticket','basis','subset','expires'); return approve(db,a,req)
      case 'revoke': fields('approval'); return revoke(db,a,req.approval)
      case 'publish': fields('approval'); return publish(db,a,req.approval)
      case 'trace': fields(); return trace(db,a)
      default: throw new InputError('未知动作')
    }
  })
}
