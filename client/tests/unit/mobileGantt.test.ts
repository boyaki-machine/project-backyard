/**
 * モバイル表示のガントの判定（src/lib/mobileGantt.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { calendarStyle, edgeStep, EDGE_MAX_STEP, pinch, shiftDays, stepSpan, tOf, xOf, zoomOf } from '../../src/lib/mobileGantt.ts'

const DAY = 86_400_000
const TZ = 'Asia/Tokyo'

/**
 * 試験用の壁時計（`lib/gantt/time.ts` と同じ契約）。Intl で tz の壁時計を読み、瞬間へ戻すときは
 * ずれを2回詰める。画面では本物の `wall` / `wallParts` を渡す
 */
function wallParts(tz: string, ms: number) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  const o = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]))
  return { y: Number(o.year), m: Number(o.month), d: Number(o.day), h: Number(o.hour), mi: Number(o.minute) }
}
function wall(tz: string, y: number, m: number, d: number, h = 0, mi = 0): number {
  const want = Date.UTC(y, m - 1, d, h, mi)
  let t = want
  for (let i = 0; i < 2; i++) {
    const p = wallParts(tz, t)
    t += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi)
  }
  return t
}
const fns = { wall, wallParts }
/** 2026-11-10 00:00 JST */
const D10 = Date.UTC(2026, 10, 9, 15)

describe('zoomOf', () => {
  it('近い切替を返し、離れていれば null', () => {
    assert.equal(zoomOf(44), 'day')
    assert.equal(zoomOf(15), 'week')
    assert.equal(zoomOf(5.2), 'month')
    assert.equal(zoomOf(28), null)
  })
})

describe('xOf / tOf', () => {
  it('行き来しても同じ時刻に戻る', () => {
    const t0 = D10 - 30 * DAY
    assert.equal(xOf(D10, t0, 44), 30 * 44)
    assert.equal(tOf(30 * 44, t0, 44), D10)
  })
})

describe('pinch', () => {
  it('指の間隔の比で幅を変え、中点の下の時刻を動かさない', () => {
    const start = { ppd: 44, dist: 100, scrollLeft: 440 }
    const r = pinch(start, 200, 100)
    assert.equal(r.ppd, 88)
    // 中点の下の時刻：前は (440+100)/44 日、後も (scrollLeft+100)/88 日
    assert.equal((r.scrollLeft + 100) / r.ppd, (440 + 100) / 44)
  })

  it('幅は上限と下限で止める。スクロール量は負にしない', () => {
    assert.equal(pinch({ ppd: 2, dist: 100, scrollLeft: 0 }, 10, 50).ppd, 1.2)
    assert.ok(pinch({ ppd: 44, dist: 100, scrollLeft: 0 }, 50, 300).scrollLeft >= 0)
  })
})

describe('shiftDays / stepSpan', () => {
  it('基準の壁時計で1日ずらす（終日は0時のまま）', () => {
    assert.equal(shiftDays(D10, TZ, 1, fns), D10 + DAY)
    assert.equal(shiftDays(D10, TZ, -2, fns), D10 - 2 * DAY)
  })

  it('夏時間の日をまたいでも壁時計の時刻を保つ', () => {
    // 2026-03-08 は America/Los_Angeles の夏時間の始まり。3/7 09:00 PST → 3/8 09:00 PDT は 23時間後
    const t = Date.UTC(2026, 2, 7, 17)
    assert.equal(shiftDays(t, 'America/Los_Angeles', 1, fns) - t, 23 * 3600_000)
  })

  it('開始は期日を越えず、期日は開始より前にならない', () => {
    const span = { s: D10, e: D10 + DAY }
    assert.equal(stepSpan(span, 's', 1, TZ, fns), null)
    assert.equal(stepSpan(span, 'e', -1, TZ, fns), null)
    assert.deepEqual(stepSpan(span, 'e', 1, TZ, fns), { s: D10, e: D10 + 2 * DAY })
    assert.deepEqual(stepSpan(span, 's', -1, TZ, fns), { s: D10 - DAY, e: D10 + DAY })
  })

  it('片方の端しか無い帯は、無い側を動かさない', () => {
    assert.equal(stepSpan({ s: null, e: D10 }, 's', 1, TZ, fns), null)
    assert.deepEqual(stepSpan({ s: null, e: D10 }, 'e', 1, TZ, fns), { s: null, e: D10 + DAY })
  })
})

describe('edgeStep', () => {
  it('左右の端 32px で送り、真ん中では送らない', () => {
    assert.equal(edgeStep(200, 0, 400), 0)
    assert.equal(edgeStep(0, 0, 400), -EDGE_MAX_STEP)
    assert.equal(edgeStep(400, 0, 400), EDGE_MAX_STEP)
    assert.ok(edgeStep(380, 0, 400) > 0)
  })
})

describe('calendarStyle', () => {
  it('日本と韓国は土曜を青・日祝を赤で刷る', () => {
    assert.equal(calendarStyle('Asia/Tokyo'), 'east')
    assert.equal(calendarStyle('Asia/Seoul'), 'east')
    assert.equal(calendarStyle('Europe/Berlin'), 'other')
  })
})
