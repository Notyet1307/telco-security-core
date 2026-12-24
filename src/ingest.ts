import { readFileSync } from 'node:fs'
import { importFile } from './store.ts'

try {
  const [file, ...extra] = process.argv.slice(2)
  if(!file || extra.length) throw new Error('用法：npm run ingest -- <batch.json>')
  const raw: unknown = JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/, ''))
  console.log(JSON.stringify(importFile(process.env.CORE_DB ?? "data/core.sqlite",raw),null,2))
} catch(e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode=1
}
