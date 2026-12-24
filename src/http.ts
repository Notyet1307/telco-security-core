import {createServer} from 'node:http'
import type {DatabaseSync} from 'node:sqlite'
import {assignment} from './assignment.ts'
import {InputError, NotFound} from './types.ts'

// 本机单域只读接口。这里不接收数据库路径或客户域，不向网络开放管理端点。
export function localApi(db:DatabaseSync) {
  return createServer((req,res)=>{
    function reply(code:number, data:unknown) {
      res.writeHead(code,{
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'
      })
      res.end(JSON.stringify(data,null,2)+'\n')
    }
    try {
      if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host??'')) return reply(403,{error:'仅接受本机地址'})
      if (req.method!=='GET') {
        res.setHeader('Allow','GET')
        return reply(405,{error:'仅支持 GET'})
      }
      const url=new URL(req.url??'/', 'http://127.0.0.1')
      if(url.pathname!=='/v1/assignment') return reply(404,{error:'接口不存在'})
      const q=url.searchParams
      for (const k of q.keys()) {
        if(!['event','at','revision'].includes(k)||q.getAll(k).length!==1) throw new InputError('查询参数无效或重复')
      }
      const id=q.get('event')
      const at=q.get('at')
      const rev=q.get('revision')
      if(!id || !at) throw new InputError('须提供 event 和 at')
      if(rev!==null && !/^[1-9]\d*$/.test(rev)) throw new InputError('revision 应为正整数')
      return reply(200,assignment(db,id,at,rev===null?undefined:Number(rev)))
    } catch(e) {
      if (e instanceof InputError) return reply(400,{error:e.message})
      if (e instanceof NotFound) return reply(404,{error:e.message})
      console.error(e)
      return reply(500,{error:'查询失败，请检查本地服务日志'})
    }
  })
}
