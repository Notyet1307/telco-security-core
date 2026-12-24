import { openStore } from './store.ts'
import {localApi} from './http.ts'
import {existsSync} from 'node:fs'

const file=process.env.CORE_DB ?? 'data/core.sqlite'
if (!existsSync(file)){
  console.error('指定的数据文件不存在。请先使用 npm run ingest -- 文件路径 导入一个批次。')
  process.exit(1)
}
const db=openStore(file,true)
const api=localApi(db)
const port=Number(process.env.PORT ?? '4319')
if(!Number.isInteger(port)||port<1||port>65535) throw new Error('PORT 无效')
api.listen(port,'127.0.0.1',()=>console.log('本机只读查询已启动 http://127.0.0.1:'+port+'/v1/assignment?event=告警编号&at=带时区的时间'))
function close(){api.close(()=>db.close())}
process.once('SIGINT',close)
process.once('SIGTERM',close)
