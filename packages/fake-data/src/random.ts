/** Seeded random numbers, so every run builds the same fake school. */
export function createRandom(seed: number) {
  let state = seed >>> 0
  // mulberry32
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) =>
      min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
    /** Roughly normal, mean 0, spread about 1. */
    normal: () => (next() + next() + next() - 1.5) * 2,
  }
}

export type Random = ReturnType<typeof createRandom>
