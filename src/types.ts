// 领域里只保存稳定标识。源系统字段、时区格式与 SQL 行都留在边界层。
export type EventRecord = {
  id: string
  hostId: string
  occurredAt: string
  source: string
}

export type Fact = {
  id: string
  kind: 'host_service' | 'service_duty'
  from: string
  to: string
  validFrom: string
  validTo: string | null
  recordedAt: string
  source: string
}

export type InputFact = Fact & { supersedes: string | null }
export type Batch = { scope: string, events: EventRecord[], facts: InputFact[] }

export class InputError extends Error {}
export class NotFound extends Error {}
