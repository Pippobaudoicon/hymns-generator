import data from './hymns.json'

export type Hymn = (typeof data)[number]
export type Festivity = 'natale' | 'pasqua'

export const hymns: Hymn[] = data
export const byNumber = new Map(hymns.map((h) => [h.songNumber, h]))
export const categories = [...new Set(hymns.map((h) => h.bookSectionTitle))].sort()
export const tags = [...new Set(hymns.flatMap((h) => h.tags))].sort()

const hasTag = (h: Hymn, tag: string) => h.tags.some((t) => t.toLowerCase() === tag)

export function sample<T>(items: T[], n: number): T[] {
  const pool = [...items]
  return Array.from({ length: Math.min(n, pool.length) }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
}

/** Hymns allowed in a position: the second is always from the sacrament section. */
export function candidates(position: number, festivity: Festivity | null): Hymn[] {
  const other = festivity === 'natale' ? 'pasqua' : 'natale'
  if (position === 2)
    return hymns.filter((h) => h.bookSectionTitle === 'sacramento' && !(festivity && hasTag(h, other)))

  if (!festivity)
    return hymns.filter((h) => !['sacramento', 'occasioni speciali', 'natale', 'pasqua'].includes(h.bookSectionTitle))

  const festive = hymns.filter(
    (h) =>
      !['sacramento', other].includes(h.bookSectionTitle) &&
      !hasTag(h, other) &&
      (h.bookSectionTitle === festivity || hasTag(h, festivity)),
  )
  // Top up to the 3 non-sacrament hymns a service needs.
  const extra = hymns.filter((h) => h.bookSectionTitle === 'occasioni speciali' && !hasTag(h, other) && !festive.includes(h))
  return [...festive, ...extra.slice(0, Math.max(0, 3 - festive.length))]
}

/** 3 hymns on the first Sunday, 4 otherwise. `recent` maps hymn number to weeks since last use. */
export function pickService(firstSunday: boolean, festivity: Festivity | null, recent = new Map<number, number>()): Hymn[] {
  const pick = (position: number, n: number) => {
    const all = candidates(position, festivity)
    // Avoid the last 5 weeks; if too few are left, the last 3; then anything.
    for (const weeks of [5, 3]) {
      const fresh = all.filter((h) => (recent.get(h.songNumber) ?? Infinity) >= weeks)
      if (fresh.length >= n) return sample(fresh, n)
    }
    return sample(all, n)
  }
  const [first, ...rest] = pick(1, firstSunday ? 2 : 3)
  return [first, ...pick(2, 1), ...rest]
}
