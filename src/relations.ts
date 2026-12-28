import type { Fact } from './types.ts'

// 纯函数调用也要排除晚到记录。传入的是已处理更正、时间已统一为 UTC 的事实。
export function relations(facts: Fact[], asOf: string) {
  const bySubject = Map.groupBy(facts, f => f.from)
  return function lookup(kind: Fact['kind'], from: string, at: string) {
    const matches = (bySubject.get(from) ?? []).filter(f =>
      f.kind === kind && f.recordedAt <= asOf &&
      f.validFrom <= at && (f.validTo === null || at < f.validTo)
    )
    matches.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    // 交接需要全局记录顺序；逐项核实时还要按目标保留全部依据。
    const targets = Array.from(Map.groupBy(matches, f => f.to), ([id, evidence]) => ({ id, evidence }))
    return { matches, targets }
  }
}
