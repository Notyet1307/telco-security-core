import { openStore } from './store.ts'
import { assignment } from './assignment.ts'

try {
  const [eventId, at, revision, ...extra]=process.argv.slice(2)
  if (!eventId || !at || extra.length) throw new Error('用法：npm run lookup -- 告警编号 查询时间 [数据版本]')
  const db=openStore(process.env.CORE_DB ?? 'data/core.sqlite',true)
  try {
    const result=assignment(db,eventId,at,revision === undefined ? undefined : Number(revision))
    console.log(JSON.stringify(result,null,2))
  } finally { db.close() }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode=1
}
