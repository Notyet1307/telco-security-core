import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { convert, profile, table, verifyExpected, type Rules } from '../src/control/mapping.ts'
import a from '../examples/control/a-map.json' with { type: 'json' }
import guide from '../examples/control/a-guide.json' with { type: 'json' }

const csv = readFileSync(new URL('../examples/control/a.csv', import.meta.url), 'utf8')
const parse = (text: string) => table(Buffer.from(text), ',')
const run = (text = csv, changes = {}, map = a) => convert(parse(text), 'domain', 'ledger', { ...guide.rules, ...changes } as Rules, map)

test('A01 B01 B02 逐行对账，合法业务的调用和未核实部门均不产生事实', () => {
  const result = run()
  assert.equal(result.total, 4)
  assert.deepEqual(result.counts, { accepted: 2, excluded: 1, pending: 1, error: 0 })
  assert.deepEqual(result.rows.map(r => [r.line,r.source,r.status]), [
    [2,'ledger/G831','accepted'], [3,'ledger/G846','accepted'], [4,'ledger/G853','excluded'], [5,'ledger/G865','pending'],
  ])
  assert.deepEqual(result.batch.ownership.map(r => [r.id,r.serviceId]), [['G831','网厅'],['G846','充值']])
  assert.equal(result.batch.ownership[1].recordedAt, '2027-01-09T18:12:00.000Z')
})

test('带引号 CRLF 只占一个物理换行，保留单元格原值及后续源行', () => {
  for (const inside of ['\r\n','\r','\n']) for (const between of ['\r\n','\r','\n']) {
    const text = ['c1,c2',`1,"a${inside}b"`,'2,b','3,c'].join(between)
    const { rows } = parse(text)
    assert.equal(rows[0].cells.c2,`a${inside}b`)
    assert.deepEqual(rows.map(r => r.line),[2,4,5])
  }
})

test('B03 同条数错名单不符合独立预期', () => {
  const wrong = run(csv.replace('CZ-02,Z','CZ-02,Y').replace('JF-09,Y','JF-09,Z'))
  assert.equal(wrong.counts.accepted, 2)
  assert.throws(() => verifyExpected(wrong, [['G831','网厅'],['G846','充值']]), /名单/)
})

test('A04 A07 码表、时区、歧义列、未知表达式和坏结构整批拒绝', () => {
  for (const changes of [{relations:{}}, {zone:''}, {hosts:null}, {changes:'delete'}, {format:'x'}, {eval:'x'}])
    assert.throws(() => run(csv, changes))
  for (const text of [csv.replace('挂接类','挂接对象'), csv.replace('起租','起始'), csv + 'a,b\n', csv + '"'])
    assert.throws(() => run(text))
  for (const map of [{...a, host:'eval(x)'}, {...a, host:a.id}, {...a, script:'x'}]) assert.throws(() => run(csv, {}, map))
  assert.throws(() => table(Buffer.from([0xff]), ','))
  assert.throws(() => run(csv.replace('G846','G831')), /ID 重用/)
})

test('A07 未知枚举待核，坏日期隔离，重复与跨行引号按源行回查', () => {
  const text = '\uFEFF' + csv.replace('电子渠道','"电子,\n""渠道"').replace('CZ-02,Z','CZ-02,?')
  const result = run(text.replace('12/01','02/31'))
  assert.deepEqual(result.counts, {accepted:0, excluded:1, pending:2, error:1})
  assert.equal(result.rows[1].line, 4)
  const input = table(Buffer.from('key;code\r\n01;"a;z"\r\n02;b'), ';')
  assert.deepEqual(input.rows[0].cells, {key:'01',code:'a;z'})
  assert.deepEqual(profile(input,['code'])[0].samples, [])
  assert.equal(run(csv + csv.split('\n')[1]).duplicates, 1)
})
