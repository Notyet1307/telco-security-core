import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openStore } from '../store.ts'
import { protect, stage } from './authority.ts'
import { check } from './mapping.ts'

// 私有试点夹具；与处理不可信请求的入口分开。此命令仅由拥有数据库文件的管理员执行。
try {
  const file = process.env.CORE_DB
  const [op,first,second,third,fourth,...extra] = process.argv.slice(2)
  check(file && fourth && !extra.length && (op === 'protect' || op === 'stage'),
    'CORE_DB 必填；protect 域 来源 任务 新凭据目录 | stage 批次 CSV 资料.json 独立验证.json')
  const db = openStore(file)
  try {
    if (op === 'protect') {
      mkdirSync(fourth,{ mode:0o700 })
      const tokens = protect(db,{scope:first,source:second,task:third})
      for (const [name,token] of Object.entries(tokens))
        writeFileSync(join(fourth,name),token,{ mode:0o600, flag:'wx' })
    } else {
      const json = (path:string) => JSON.parse(readFileSync(path,'utf8'))
      stage(db,first,resolve(second),json(third),json(fourth))
    }
    console.log(JSON.stringify({op,ok:true}))
  } finally { db.close() }
} catch (e) {
  console.error(e instanceof Error ? e.message : '管理失败')
  process.exitCode = 1
}
