import { afterEach, expect, it } from 'vitest'
import { html, render } from '../mini'

// Template parsing that happy-dom's HTML parser gets wrong.

afterEach(() => document.body.replaceChildren())

it('a "<" in text right before a value stays text (not mistaken for a tag name)', () => {
  const root = document.createElement('div')
  render(html`<p>a <${5} b</p>`, root)
  expect(root.querySelector('p')!.textContent).toBe('a <5 b')
  render(html`<p>a <${5} b=${2}</p>`, root)
  expect(root.querySelector('p')!.textContent).toBe('a <5 b=2')
  render(html`<p>x <${5} isn't <i>y</i></p>`, root)
  expect(root.querySelector('p')!.textContent).toBe("x <5 isn't y")
  render(html`a <${5}`, root)
  expect(root.textContent).toBe('a <5')
})

it('a relative .src is assigned once, so re-rendering does not reload an iframe', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const view = (n: number) => html`<p>${n}</p><iframe .src=${'/test-api/login'}></iframe>`
  render(view(0), root)
  const frame = root.querySelector('iframe')!
  let loads = 0
  frame.addEventListener('load', () => loads++)
  await new Promise((r) => frame.addEventListener('load', r, { once: true }))
  for (let i = 1; i <= 3; i++) render(view(i), root) // only the <p> changes
  await new Promise((r) => setTimeout(r, 300))
  expect(root.querySelector('p')!.textContent).toBe('3')
  expect(loads).toBe(1)
})

it('form values and scroll positions are assigned again when what limits them changes', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const options = (list: string[]) => list.map((o) => html`<option value=${o}>${o}</option>`)

  const select = (list: string[]) => html`<select .value=${'b'}>${options(list)}</select>`
  render(select(['a', 'c']), root) // no "b" yet
  render(select(['a', 'b']), root)
  expect(root.querySelector('select')!.value).toBe('b')

  const listbox = (list: string[]) => html`<select size="4" .value=${'b'}>${options(list)}</select>`
  render(listbox([]), root)
  render(listbox(['a', 'b']), root)
  expect(root.querySelector('select')!.value).toBe('b')

  const range = (max: number) => html`<input type="range" max=${max} .value=${'150'} />`
  render(range(100), root)
  expect(root.querySelector('input')!.value).toBe('100')
  render(range(200), root)
  expect(root.querySelector('input')!.value).toBe('150')

  const log = (n: number) =>
    html`<div style="height: 50px; overflow: auto" .scrollTop=${1e6}>${Array.from({ length: n }, () => html`<p>x</p>`)}</div>`
  render(log(10), root)
  const box = root.querySelector('div')!
  const before = box.scrollTop
  render(log(30), root)
  expect(box.scrollTop).toBeGreaterThan(before) // still at the bottom
  expect(box.scrollTop + box.clientHeight).toBeGreaterThanOrEqual(box.scrollHeight - 1)
})

it('a custom element that holds a value back gets it again on the next render', () => {
  // Like a third-party select: it only accepts a value that is among its options.
  class PickOne extends HTMLElement {
    #value = ''
    get options() {
      return (this.getAttribute('options') ?? '').split(' ')
    }
    get value() {
      return this.#value
    }
    set value(v: string) {
      this.#value = this.options.includes(v) ? v : ''
    }
  }
  customElements.define('x-pick-one', PickOne)
  const root = document.createElement('div')
  const view = (options: string) => html`<x-pick-one options=${options} .value=${'b'}></x-pick-one>`
  render(view('a c'), root)
  render(view('a b'), root)
  expect(root.querySelector<PickOne>('x-pick-one')!.value).toBe('b')
})
