import { afterEach, expect, it } from 'vitest'
import { Component, css, define, each, html, signal, tick } from '../mini'

afterEach(() => document.body.replaceChildren())

it('upgrades elements that were in the page before define(), keeping early properties', async () => {
  class Late extends Component {
    static props = { label: String, count: { type: Number, default: 0 } }
    declare label: string
    declare count: number
    render() {
      return html`<b>${this.label}:${this.count}</b>`
    }
  }
  document.body.innerHTML = '<x-late label="from-attr"></x-late>'
  const el = document.querySelector('x-late') as Late
  el.count = 5 // set while it's still a plain HTMLElement
  define('x-late', Late)
  expect(el.shadowRoot!.textContent).toBe('from-attr:5')
  el.setAttribute('label', 'changed')
  await tick()
  expect(el.shadowRoot!.textContent).toBe('changed:5')
})

it('a failed first render does not skip mounted(), and the component recovers', async () => {
  const log: string[] = []
  const ready = signal(false)
  class Flaky extends Component {
    render() {
      if (!ready.value) throw new Error('not ready')
      return html`ready`
    }
    mounted() {
      log.push('mounted')
    }
  }
  define('x-flaky', Flaky)
  const errors: unknown[] = []
  const onError = (e: ErrorEvent) => {
    errors.push(e.error)
    e.preventDefault() // keep the expected error out of the test runner's uncaught-error check
  }
  window.addEventListener('error', onError)
  try {
    const el = document.createElement('x-flaky')
    document.body.append(el)
    expect(errors).toHaveLength(1)
    expect(log).toEqual(['mounted'])
    ready.value = true
    await tick()
    expect(el.shadowRoot!.textContent).toBe('ready')
  } finally {
    window.removeEventListener('error', onError)
  }
})

it('runs the real custom element lifecycle: connect, disconnect, reconnect', async () => {
  const log: string[] = []
  class Life extends Component {
    n = signal(0)
    render() {
      return html`${this.n.value}`
    }
    mounted() {
      log.push('mounted')
      return () => log.push('cleanup')
    }
    unmounted() {
      log.push('unmounted')
    }
  }
  define('x-life', Life)
  const el = document.createElement('x-life') as Life
  document.body.append(el)
  const other = document.createElement('div')
  document.body.append(other)
  other.append(el) // a move is disconnect + connect for custom elements
  el.n.value = 3
  await tick()
  el.remove()
  el.n.value = 4 // no render while detached
  await tick()
  expect(el.shadowRoot!.textContent).toBe('3')
  document.body.append(el)
  expect(el.shadowRoot!.textContent).toBe('4')
  expect(log).toEqual(['mounted', 'cleanup', 'unmounted', 'mounted', 'cleanup', 'unmounted', 'mounted'])
})

it('shares one constructable stylesheet per class, scoped to the shadow root', () => {
  class Red extends Component {
    static styles = css`p { color: rgb(255, 0, 0); }`
    render() {
      return html`<p>red</p>`
    }
  }
  define('x-red', Red)
  document.body.innerHTML = '<x-red></x-red><x-red></x-red><p id="page">page</p>'
  const [a, b] = document.querySelectorAll('x-red')
  expect(a.shadowRoot!.adoptedStyleSheets).toHaveLength(1)
  expect(a.shadowRoot!.adoptedStyleSheets[0]).toBe(b.shadowRoot!.adoptedStyleSheets[0])
  expect(a.shadowRoot!.querySelector('style')).toBeNull() // no fallback <style> needed
  expect(getComputedStyle(a.shadowRoot!.querySelector('p')!).color).toBe('rgb(255, 0, 0)')
  expect(getComputedStyle(document.getElementById('page')!).color).not.toBe('rgb(255, 0, 0)')
})

it('classes listing the same string share one sheet; own strings get their own and win', () => {
  const base = css`p { color: rgb(255, 0, 0); margin: 0; }`
  class Base1 extends Component {
    static styles = [base, css`p { color: rgb(0, 0, 255); }`]
    render() {
      return html`<p>one</p>`
    }
  }
  class Base2 extends Component {
    static styles = [base, css`p { color: rgb(0, 128, 0); }`]
    render() {
      return html`<p>two</p>`
    }
  }
  define('x-shared-1', Base1)
  define('x-shared-2', Base2)
  document.body.innerHTML = '<x-shared-1></x-shared-1><x-shared-2></x-shared-2>'
  const [a, b] = [...document.querySelectorAll('x-shared-1, x-shared-2')].map((el) => el.shadowRoot!)
  expect(a.adoptedStyleSheets).toHaveLength(2)
  expect(a.adoptedStyleSheets[0]).toBe(b.adoptedStyleSheets[0]) // the same object
  expect(a.adoptedStyleSheets[1]).not.toBe(b.adoptedStyleSheets[1])
  expect(getComputedStyle(a.querySelector('p')!).color).toBe('rgb(0, 0, 255)') // own rules come last and win
  expect(getComputedStyle(b.querySelector('p')!).color).toBe('rgb(0, 128, 0)')
  expect(getComputedStyle(a.querySelector('p')!).marginTop).toBe('0px') // base still applies
})

it('without constructable stylesheets, each string gets its own fallback <style>, in order', async () => {
  const replaceSync = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'replaceSync')!
  delete (CSSStyleSheet.prototype as any).replaceSync
  // A separate copy of the library (different URL), loaded while replaceSync is hidden.
  const url = '../mini.ts?no-adopt'
  const m: typeof import('../mini') = await import(/* @vite-ignore */ url).finally(() =>
    Object.defineProperty(CSSStyleSheet.prototype, 'replaceSync', replaceSync),
  )
  // The first string declares a default namespace. That must stay inside its own sheet, as it does
  // with adopted sheets: joined into one <style>, it would stop the second string's `p` from matching.
  const base = m.css`@namespace url(http://www.w3.org/2000/svg); circle { fill: red; } p { color: rgb(255, 0, 0); }`
  const own = m.css`p { color: rgb(0, 0, 255); }`
  class Fallback extends m.Component {
    static styles = [base, [own]]
    render() {
      return m.html`<p>x</p>`
    }
  }
  m.define('x-fallback-styles', Fallback)
  document.body.innerHTML = '<x-fallback-styles></x-fallback-styles>'
  const root = document.querySelector('x-fallback-styles')!.shadowRoot!
  expect(root.adoptedStyleSheets).toHaveLength(0)
  const styles = [...root.querySelectorAll('style[data-mini]')]
  expect(styles.map((st) => st.textContent)).toEqual([base, own])
  expect(root.firstElementChild).toBe(styles[0]) // at the top of the shadow root
  expect(getComputedStyle(root.querySelector('p')!).color).toBe('rgb(0, 0, 255)')
  await tick() // later renders don't add more
  expect(root.querySelectorAll('style[data-mini]')).toHaveLength(2)
})

it('light-DOM components use page styles', () => {
  const style = document.createElement('style')
  style.textContent = '.light-text { color: rgb(0, 128, 0); }'
  document.head.append(style)
  class Light extends Component {
    static shadow = false
    render() {
      return html`<span class="light-text">light</span>`
    }
  }
  define('x-light', Light)
  document.body.innerHTML = '<x-light></x-light>'
  expect(getComputedStyle(document.querySelector('.light-text')!).color).toBe('rgb(0, 128, 0)')
  style.remove()
})

it('child components receive rich data through .prop bindings', async () => {
  class Item extends Component {
    static props = { user: { type: Object, attribute: false } }
    declare user: { name: string }
    render() {
      return html`${this.user?.name}`
    }
  }
  define('x-item', Item)
  class List extends Component {
    users = signal([{ id: 1, name: 'Ada' }])
    render() {
      return html`${each(this.users.value, 'id', (u) => html`<x-item .user=${u}></x-item>`)}`
    }
  }
  define('x-list', List)
  const list = document.createElement('x-list') as List
  document.body.append(list)
  list.users.value = [...list.users.value, { id: 2, name: 'Grace' }]
  await tick()
  const names = [...list.shadowRoot!.querySelectorAll('x-item')].map((i) => i.shadowRoot!.textContent)
  expect(names).toEqual(['Ada', 'Grace'])
})

it('a keyed each() move does not unmount and remount a component', async () => {
  const log: string[] = []
  class Moved extends Component {
    static props = { label: String }
    declare label: string
    render() {
      log.push('render ' + this.label)
      return html`${this.label}`
    }
    mounted() {
      log.push('mounted ' + this.label)
    }
    unmounted() {
      log.push('unmounted ' + this.label)
    }
  }
  define('x-moved', Moved)
  const { render } = await import('../mini')
  const root = document.createElement('div')
  document.body.append(root)
  const view = (ids: string[]) => html`${each(ids, (id) => id, (id) => html`<x-moved label=${id}></x-moved>`)}`
  render(view(['a', 'b', 'c']), root)
  await tick()
  log.length = 0
  render(view(['c', 'a', 'b']), root) // c is the one that moves
  await tick()
  expect([...root.querySelectorAll('x-moved')].map((el) => el.shadowRoot!.textContent)).toEqual(['c', 'a', 'b'])
  // Needs Node.moveBefore(); without it the browser can only remove and re-insert.
  if ('moveBefore' in Element.prototype) expect(log).toEqual([])
})
