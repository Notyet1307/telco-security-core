import type { EventRecord, Fact } from './types.ts'

type Assignment = {
  status: 'suggested' | 'needs_review'
  serviceId: string | null
  teamId: string | null
  reason: 'ok' | 'service_missing' | 'service_conflict' | 'duty_missing' | 'duty_conflict'
  evidence: Fact[]
}

export function resolveAssignment(event: EventRecord, asOf: string, facts: Fact[]): Assignment {
  // recordedAt 限制当时可知的信息。validFrom / validTo 决定关系在哪一刻成立。
  // 全部时间已规范为带毫秒的 UTC 字符串，可以直接比较。
  function lookup(kind: Fact['kind'], from: string, at: string) {
    const matches = facts.filter(f =>
      f.kind === kind && f.from === from && f.recordedAt <= asOf &&
      f.validFrom <= at && (f.validTo === null || at < f.validTo)
    )
    matches.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    // 多条记录可以支持同一目标。仅对目标去重，保留全部有效证据。
    const targets = [...new Set(matches.map(f => f.to))]
    return { matches, targets }
  }

  const service = lookup('host_service', event.hostId, event.occurredAt)
  if (service.targets.length !== 1) {
    return {
      status: 'needs_review', serviceId: null, teamId: null,
      reason: service.targets.length === 0 ? 'service_missing' : 'service_conflict',
      evidence: service.matches,
    }
  }

  // 告警属于事发时的业务，接手人按此次查询时的排班确定。
  const serviceId = service.targets[0]
  const duty = lookup('service_duty', serviceId, asOf)
  const evidence = [...service.matches, ...duty.matches]
  if (duty.targets.length !== 1) {
    return {
      status: 'needs_review', serviceId, teamId: null,
      reason: duty.targets.length === 0 ? 'duty_missing' : 'duty_conflict',
      evidence,
    }
  }
  return { status: 'suggested', serviceId, teamId: duty.targets[0], reason: 'ok', evidence }
}
