import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { batch, computed, effect, signal, tick, untrack } from '../mini'

setFlagsFromString('--expose_gc')
const gc = runInNewContext('gc') as () => void

/**
 * True once `ref`'s target has been garbage collected. Build and drop the objects inside a
 * synchronous helper: a suspended async test can keep temporaries alive in its own frame.
 */
async function collected(ref: WeakRef<object>): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    await tick()
    gc()
  }
  return ref.deref() === undefined
}

describe('signals', () => {
  it('reads and writes', () => {
    const s = signal(1)
    expect(s.value).toBe(1)
    s.value = 2
    expect(s.value).toBe(2)
    expect(s.peek()).toBe(2)
  })

  it('effect runs immediately and on change', () => {
    const s = signal(1)
    const seen: number[] = []
    effect(() => {
      seen.push(s.value)
    })
    s.value = 2
    s.value = 2 // same value: no re-run
    s.value = 3
    expect(seen).toEqual([1, 2, 3])
  })

  it('effect cleanup runs before re-run and on dispose', () => {
    const s = signal(0)
    const log: string[] = []
    const stop = effect(() => {
      const v = s.value
      log.push(`run ${v}`)
      return () => log.push(`clean ${v}`)
    })
    s.value = 1
    stop()
    s.value = 2
    expect(log).toEqual(['run 0', 'clean 0', 'run 1', 'clean 1'])
  })

  it('tracks dependencies dynamically', () => {
    const flag = signal(true)
    const a = signal('a')
    const b = signal('b')
    const fn = vi.fn(() => (flag.value ? a.value : b.value))
    effect(fn)
    expect(fn).toHaveBeenCalledTimes(1)
    b.value = 'B' // not a dependency yet
    expect(fn).toHaveBeenCalledTimes(1)
    flag.value = false
    expect(fn).toHaveBeenCalledTimes(2)
    a.value = 'A' // no longer a dependency
    expect(fn).toHaveBeenCalledTimes(2)
    b.value = 'BB'
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('computed is lazy and cached', () => {
    const s = signal(2)
    const fn = vi.fn(() => s.value * 10)
    const c = computed(fn)
    expect(fn).not.toHaveBeenCalled()
    expect(c.value).toBe(20)
    expect(c.value).toBe(20)
    expect(fn).toHaveBeenCalledTimes(1)
    s.value = 3
    expect(c.value).toBe(30)
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('effects re-run when a computed changes', () => {
    const first = signal('Ada')
    const last = signal('Lovelace')
    const full = computed(() => `${first.value} ${last.value}`)
    const seen: string[] = []
    effect(() => {
      seen.push(full.value)
    })
    last.value = 'Byron'
    expect(seen).toEqual(['Ada Lovelace', 'Ada Byron'])
  })

  it('a computed is released by its sources once its last effect is disposed', async () => {
    const source = signal(1)
    const ref = (() => {
      const c = computed(() => source.value * 2)
      const dispose = effect(() => {
        c.value
      })
      dispose()
      return new WeakRef(c)
    })()
    expect(await collected(ref)).toBe(true)
  })

  it('a computed read outside any effect does not stay subscribed to its sources', async () => {
    const source = signal(1)
    const ref = (() => {
      const c = computed(() => source.value + 1)
      expect(c.value).toBe(2)
      return new WeakRef(c)
    })()
    expect(await collected(ref)).toBe(true)
  })

  it('a released computed recomputes when read again', async () => {
    const source = signal(1)
    const c = computed(() => source.value * 10)
    const dispose = effect(() => {
      c.value
    })
    dispose()
    await tick()
    source.value = 2
    expect(c.value).toBe(20)
    const seen: number[] = []
    effect(() => {
      seen.push(c.value)
    })
    source.value = 3
    expect(seen).toEqual([20, 30])
  })

  it('a computed is not recomputed when an unrelated signal re-runs its effect', () => {
    const source = signal(1)
    const other = signal('a')
    const fn = vi.fn(() => source.value * 2)
    const c = computed(fn)
    effect(() => {
      c.value
      other.value
    })
    other.value = 'b'
    other.value = 'c'
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('batch runs effects once', () => {
    const a = signal(1)
    const b = signal(1)
    const fn = vi.fn(() => a.value + b.value)
    effect(fn)
    batch(() => {
      a.value = 2
      b.value = 3
    })
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('untrack does not subscribe', () => {
    const a = signal(1)
    const fn = vi.fn(() => untrack(() => a.value))
    effect(fn)
    a.value = 2
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries a failed computed after its input changes', () => {
    const s = signal(0)
    const c = computed(() => {
      if (!s.value) throw new Error('not ready')
      return s.value
    })
    let value = 0
    const stop = effect(() => {
      try {
        value = c.value
      } catch {}
    })
    s.value = 1
    expect(value).toBe(1)
    stop()
  })

  it('detects runaway effect loops', () => {
    const s = signal(0)
    expect(() =>
      effect(() => {
        s.value = s.value + 1
      }),
    ).toThrow(/effect loop/)
  })

  it('signals stringify to their value', () => {
    expect(`${signal(5)}`).toBe('5')
  })
})

describe('effect re-runs', () => {
  it('an effect that changes a signal it reads re-runs after it finishes, keeping each cleanup', () => {
    const s = signal(0)
    const log: string[] = []
    const stop = effect(() => {
      const v = s.value
      if (v < 1) s.value = 1
      log.push(`run ${v}`)
      return () => log.push(`clean ${v}`)
    })
    expect(log).toEqual(['run 0', 'clean 0', 'run 1'])
    stop()
    expect(log).toEqual(['run 0', 'clean 0', 'run 1', 'clean 1'])
  })

  it('re-runs after changing a signal it read, even if it reads it again', () => {
    const s = signal(0)
    const log: number[] = []
    effect(() => {
      const v = s.value
      if (v < 3) s.value = v + 1
      log.push(s.value) // the second read must not hide the change from the first
    })
    expect(log).toEqual([1, 2, 3, 3])
  })

  it('completes a run before re-running after a synchronous write, so no cleanup is lost', () => {
    const count = signal(0)
    const live = new Set<number>()
    const stop = effect(() => {
      const value = count.value
      live.add(value)
      if (value === 0) count.value = 1
      return () => {
        live.delete(value)
      }
    })
    stop()
    expect([...live]).toEqual([])
  })

  it('an effect that stops itself keeps no subscriptions and still runs its last cleanup', () => {
    const a = signal(0)
    const b = signal(0)
    const log: string[] = []
    let stop = () => {}
    stop = effect(() => {
      const v = a.value
      if (v === 1) stop()
      void b.value // read after stopping
      log.push(`run ${v}`)
      return () => log.push(`clean ${v}`)
    })
    a.value = 1
    expect(log).toEqual(['run 0', 'clean 0', 'run 1', 'clean 1'])
    b.value = 1
    a.value = 2
    expect(log).toHaveLength(4)
  })
})

describe('computed equality', () => {
  it('readers re-run only when the result changes', () => {
    const n = signal(1)
    const even = computed(() => n.value % 2 === 0)
    const seen: boolean[] = []
    const cleanup = vi.fn()
    effect(() => {
      seen.push(even.value)
      return cleanup
    })
    n.value = 3
    n.value = 5
    expect(seen).toEqual([false])
    expect(cleanup).not.toHaveBeenCalled()
    n.value = 6
    n.value = 7
    expect(seen).toEqual([false, true, false])
  })

  it('compares with Object.is: NaN is unchanged, a new object is a change, the same object is not', () => {
    const n = signal(0)
    const list: number[] = []
    const runs = { nan: 0, fresh: 0, same: 0 }
    const nan = computed(() => n.value * NaN)
    const fresh = computed(() => ({ n: n.value }))
    const same = computed(() => {
      list.push(n.value) // changed in place
      return list
    })
    effect(() => void (nan.value, runs.nan++))
    effect(() => void (fresh.value, runs.fresh++))
    effect(() => void (same.value, runs.same++))
    n.value++
    expect(runs).toEqual({ nan: 1, fresh: 2, same: 1 })
  })

  it('stops at the first unchanged computed in a chain', () => {
    const n = signal(1)
    const sign = computed(() => Math.sign(n.value))
    const label = vi.fn(() => (sign.value > 0 ? 'plus' : 'minus'))
    const text = computed(label)
    const run = vi.fn(() => void text.value)
    effect(run)
    n.value = 2
    expect(label).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)
    n.value = -2
    expect(label).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenCalledTimes(2)
    expect(text.value).toBe('minus')
  })

  it('a diamond runs its effect once, with consistent values', () => {
    const n = signal(1)
    const double = computed(() => n.value * 2)
    const parity = computed(() => n.value % 2)
    const seen: string[] = []
    effect(() => void seen.push(`${double.value}/${parity.value}`))
    n.value = 3 // parity is unchanged, double isn't
    n.value = 4
    expect(seen).toEqual(['2/1', '6/1', '8/0'])
  })

  it('does not compute something the effect no longer reads', () => {
    const user = signal<{ name: string } | null>({ name: 'Ada' })
    const loggedIn = computed(() => user.value !== null)
    const name = vi.fn(() => user.value!.name) // would throw when logged out
    const upper = computed(() => name().toUpperCase())
    const seen: string[] = []
    effect(() => void seen.push(loggedIn.value ? upper.value : 'nobody'))
    user.value = null
    expect(seen).toEqual(['ADA', 'nobody'])
    expect(name).toHaveBeenCalledTimes(1)
  })

  it('failing and recovering are changes, even back to the same result', () => {
    const report = vi.fn()
    vi.stubGlobal('reportError', report)
    try {
      const bad = signal(false)
      const c = computed(() => {
        if (bad.value) throw new Error('bad')
        return 'ok'
      })
      const seen: string[] = []
      effect(() => void seen.push(c.value))
      bad.value = true
      expect(report).toHaveBeenCalledOnce()
      bad.value = false
      expect(seen).toEqual(['ok', 'ok'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a batch that puts the result back does not run the effect', () => {
    const a = signal(1)
    const b = signal(2)
    const sum = computed(() => a.value + b.value)
    const run = vi.fn(() => void sum.value)
    effect(run)
    batch(() => {
      a.value = 2
      b.value = 1
    })
    expect(run).toHaveBeenCalledTimes(1)
    a.value = 5 // still subscribed
    expect(run).toHaveBeenCalledTimes(2)
  })
})
