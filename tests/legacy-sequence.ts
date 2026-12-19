import { describe as registerSuite, test as registerTest } from "vite-plus/test"

// The legacy fixtures mutate one shared state during collection. Capture assertions
// in order while running each setup synchronously, then register its Vitest suite.
export function legacySequence() {
  type Case = { name: string; run: () => void }
  let collecting: Case[] | undefined
  return {
    describe(name: string, setup: () => void) {
      const previous = collecting
      const cases: Case[] = []
      collecting = cases
      try { setup() } finally { collecting = previous }
      registerSuite(name, () => { for (const { name, run } of cases) registerTest(name, run) })
    },
    test(name: string, run: () => void) {
      if (collecting) collecting.push({ name, run })
      else registerTest(name, run)
    },
  }
}
