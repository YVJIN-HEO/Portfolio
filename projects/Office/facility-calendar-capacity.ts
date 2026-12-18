/** Number of resource rows that fit, reserving the overflow pill when needed. */
export function fittingFacilityRows(availableHeight: number, rowHeights: readonly number[], gap: number, pillHeight: number, prefixHeight = 0): number {
  if (availableHeight <= 0 || rowHeights.length === 0) return 0

  const prefix = prefixHeight > 0 ? prefixHeight + gap : 0
  const total = prefix + rowHeights.reduce((sum, height) => sum + height, 0) + gap * (rowHeights.length - 1)
  if (total <= availableHeight) return rowHeights.length

  let used = prefix + pillHeight
  let visible = 0
  for (const height of rowHeights.slice(0, -1)) {
    if (used + height + gap > availableHeight) break
    used += height + gap
    visible += 1
  }
  return visible
}
