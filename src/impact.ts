import type { DatabaseSync } from 'node:sqlite'
import { iso } from './adapter.ts'
import { relations } from './relations.ts'
import { readHostContext } from './store.ts'

export function impact(db: DatabaseSync, host: string, at: string, asOf = new Date().toISOString(), revision?: number) {
  const planned = iso(at)
  const context = readHostContext(db, host, asOf, revision)
  const lookup = relations(context.facts, context.asOf)
  const ownership = lookup('host_service', context.host, planned)
  const services = ownership.targets.map(({ id: serviceId, evidence }) => {
    const duty = lookup('service_duty', serviceId, planned)
    const teams = duty.targets.map(({ id: teamId, evidence }) => ({ teamId, evidence }))
    return {
      serviceId, ownershipEvidence: evidence,
      dutyStatus: teams.length === 0 ? 'duty_missing' : teams.length > 1 ? 'duty_conflict' : 'ok',
      teams,
    }
  })
  return {
    scope: context.scope, dataRevision: context.revision, ruleVersion: 'impact/1',
    host: context.host, at: planned, asOf: context.asOf,
    rangeStatus: '范围待核',
    gap: services.length === 0 ? '缺少拟变更时刻的有效归属证据' : null,
    services,
  }
}
