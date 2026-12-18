import test from 'node:test'
import assert from 'node:assert/strict'
import rows from './bookings.json' with { type: 'json' }
import { merge } from './merge.ts'
import { discover } from './discovery.ts'

const [a, b] = rows
const initial = merge(null, a, [b], 0)
test('첫 수집 이후에도 현장에서 변경한 메모와 장비를 보존한다', () => {
  const legacy = { current: { ...a, note: '재촬영', equipment: ['C'] }, snapshot: {}, overrides: [] }
  const first = merge(legacy, a, [b], 0)
  const second = merge(first, { ...a, note: '변경', start: 520 }, [b], 0)
  assert.deepEqual(second.current, { ...legacy.current, start: 520 })
  assert.equal(second.snapshot.note, '변경')
})
test('기존 중복은 허용하되 시간과 장비 변경, 취소 복원은 다시 검증한다', () => {
  const others = [{ ...b, start: 590 }]
  const before = structuredClone(initial)
  assert.equal(merge(initial, { ...a, equipment: ['B','A','B'], note: '편집' }, others, 0).current.note, '편집')
  assert.throws(() => merge(initial, { ...a, end: 601 }, [b], 0), /장비/)
  assert.throws(() => merge(initial, { ...a, equipment: ['B'] }, others, 0), /장비/)
  const cancel = merge(initial, { ...a, status: 'cancelled' }, others, 0)
  assert.throws(() => merge(cancel, a, others, 0), /장비/)
  assert.deepEqual(initial, before)
})
test('인접 시간은 허용하고 완료된 지난 예약은 유지한다', () => {
  assert.deepEqual(initial.current, a)
  assert.throws(() => merge(null, { ...a, end: a.start }, [], 0), /종료/)
  const done = merge(initial, { ...a, status: 'completed' }, [], 601)
  assert.equal(merge(done, a, [], 601).current.status, 'completed')
})
test('큰 예약 번호를 정밀하게 구분하고 마지막 반영 지점에서 재개한다', async () => {
  const cursor = { nextPage: 1, totalPages: 2, watermark: '9007199254740992' }
  const pages = [['9007199254740993', '9007199254740992'], ['2']]
  const read = async p => ({ ids: pages[p - 1], totalPages: 2 })
  const saved = []
  const store = async (next, ids) => saved.push([next.nextPage, ids])
  const resume = await discover(cursor, read, store, 1)
  await discover(resume, read, store)
  assert.deepEqual(saved, [[2, ['9007199254740993']], [3, []]])
  await assert.rejects(discover(cursor, async () => ({ ids: [], totalPages: 2 }), store), /중간/)
  assert.equal(saved.length, 2)
})
