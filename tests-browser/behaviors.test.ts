import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { behavior, start, tick } from '../mini'

// happy-dom's selector parser rejects valid CSS escapes, so names that need escaping are tested here.

let stop: () => void
beforeAll(() => {
  stop = start()
})
afterAll(() => stop())
afterEach(() => document.body.replaceChildren())

it('behavior names with quotes or backslashes work for mounting and data-action', async () => {
  const name = 'say"hi\\'
  document.body.innerHTML = `<div data-behavior='${name}'><button data-action='${name}#run'>b</button></div>`
  await tick()
  const run = vi.fn()
  behavior(name, () => ({ run }))
  document.querySelector('button')!.click()
  expect(run).toHaveBeenCalledOnce()
})
