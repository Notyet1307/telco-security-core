import { relations } from './relations.ts'
import type { EventRecord, Fact } from './types.ts'

type Assignment = {
  status: 'suggested' | 'needs_review'
  serviceId: string | null
  teamId: string | null
  reason: 'ok' | 'service_missing' | 'service_conflict' | 'duty_missing' | 'duty_conflict'
  evidence: Fact[]
}

export function resolveAssignment(event: EventRecord, asOf: string, facts: Fact[]): Assignment {
  const lookup = relations(facts, asOf)

  const service = lookup('host_service', event.hostId, event.occurredAt)
  if (service.targets.length !== 1) {
    return {
      status: 'needs_review', serviceId: null, teamId: null,
      reason: service.targets.length === 0 ? 'service_missing' : 'service_conflict',
      evidence: service.matches,
    }
  }

  // 告警属于事发时的业务，接手人按此次查询时的排班确定。
  const serviceId = service.targets[0].id
  const duty = lookup('service_duty', serviceId, asOf)
  const evidence = [...service.matches, ...duty.matches]
  if (duty.targets.length !== 1) {
    return {
      status: 'needs_review', serviceId, teamId: null,
      reason: duty.targets.length === 0 ? 'duty_missing' : 'duty_conflict',
      evidence,
    }
  }
  return { status: 'suggested', serviceId, teamId: duty.targets[0].id, reason: 'ok', evidence }
}
