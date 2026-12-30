import { existsSync, readFileSync } from 'node:fs'
import { openStore } from '../store.ts'
import { InputError } from '../types.ts'
import { check } from './mapping.ts'
import { pi } from './model.ts'
import { execute } from './service.ts'

try {
  const file = process.env.CORE_DB
  check(file && existsSync(file) && process.argv.length === 2, '需要指定已保护的 CORE_DB，stdin 传请求，fd 3 传凭据')
  const db = openStore(file)
  try {
    const token = readFileSync(3,'utf8').trim()
    const request: unknown = JSON.parse(readFileSync(0,'utf8'))
    const model = process.env.PILOT_MODEL ? pi(process.env.PILOT_MODEL) : undefined
    console.log(JSON.stringify(execute(db,token,request,model),null,2))
  } finally { db.close() }
} catch (e) {
  console.error(e instanceof InputError ? e.message : '请求或受信任入口异常')
  process.exitCode = 1
}
