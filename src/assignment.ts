import type { DatabaseSync } from 'node:sqlite'
import { readContext } from './store.ts'
import { resolveAssignment } from './resolve.ts'

const reasonText = {
  ok: '已匹配事发业务与查询时的值班班组',
  service_missing: '缺少事发时的有效归属，请资源管理员确认',
  service_conflict: '同一主机存在多项业务归属，请先确认告警对应的业务',
  duty_missing: '已知业务，缺少有效排班，请值班长补查',
  duty_conflict: '排班指向不同班组，请值班长确认'
}

// 命令行和 HTTP 共用这个入口。查询不会改变告警状态，也不推断工单已被签收。
export function assignment(db:DatabaseSync, eventId:string, at:string, revision?:number) {
  const {scope,revision:dataRevision,event,asOf,facts}=readContext(db,eventId,at,revision)
  const result=resolveAssignment(event,asOf,facts)
  return {
    scope, dataRevision, ruleVersion:'assignment/1', event, asOf,
    ...result, explanation:reasonText[result.reason],
  }
}
