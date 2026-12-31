import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { action, behavior, start, tick } from '../mini'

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

it('data-action="load->…" runs for real image and iframe loads', async () => {
  const loaded: string[] = []
  action('test-real-load', (_e, el) => void loaded.push(el.tagName))
  const src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
  const box = document.createElement('div')
  box.innerHTML = `<img data-action="load->test-real-load"><iframe data-action="load->test-real-load" src="/test-api/login"></iframe>`
  document.body.append(box)
  await tick()
  box.querySelector('img')!.src = src
  await expect.poll(() => [...new Set(loaded)].sort()).toEqual(['IFRAME', 'IMG'])
})
