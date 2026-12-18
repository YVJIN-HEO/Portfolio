export function isNewReserveIdx(id: string, watermark: string): boolean {
  if (!/^\d{1,50}$/.test(id) || !/^\d{1,50}$/.test(watermark)) throw new Error('예약번호 기준을 확인할 수 없습니다.')
  return BigInt(id) > BigInt(watermark)
}

type Page = { ids: string[]; totalPages: number }
type Cursor = { nextPage: number; totalPages: number; watermark: string }

// 체크포인트 저장이 끝난 페이지만 건너뛴다. 수집 중에는 시작 시점의 기준 번호를 유지한다.
export async function discover(
  cursor: Cursor,
  readPage: (page: number) => Promise<Page>,
  checkpoint: (next: Cursor, ids: string[]) => Promise<void>,
  limit = 3,
): Promise<Cursor> {
  for (let i = 0; i < Math.min(limit, 3) && cursor.nextPage <= cursor.totalPages; i++) {
    const page = cursor.nextPage
    const result = await readPage(page)
    const ids = result.ids.filter(id => isNewReserveIdx(id, cursor.watermark))
    const totalPages = Math.max(cursor.totalPages, page, result.totalPages)
    if (!result.ids.length && page < totalPages) throw new Error('중간 페이지가 비어 있습니다.')
    cursor = { ...cursor, nextPage: page + 1, totalPages }
    await checkpoint(cursor, ids)
  }
  return cursor
}
