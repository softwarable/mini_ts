import { afterEach, describe, expect, it, vi } from 'vitest'
import { Component, type ComponentStyles, type PropDef, computed, css, define, each, html, signal, tick, when } from '../mini'

const text = (el: Element | ShadowRoot | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

let n = 0
/** Unique tag per test so definitions don't collide. */
const tag = (name: string) => `${name}-${++n}`

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Component', () => {
  it('renders into a shadow root on connect', () => {
    class Hello extends Component {
      render() {
        return html`<p>hello</p>`
      }
    }
    const t = tag('x-hello')
    define(t, Hello)
    const el = document.createElement(t)
    document.body.append(el)
    expect(text(el.shadowRoot!)).toBe('hello')
  })

  it('reads typed props from attributes', () => {
    class Card extends Component {
      static props = {
        title: String,
        count: { type: Number, default: 1 },
        open: Boolean,
        tags: { type: Array, default: () => [] },
        maxItems: Number,
      }
      declare title: string
      declare count: number
      declare open: boolean
      declare tags: string[]
      declare maxItems: number
      render() {
        return html`${this.title}|${this.count + 1}|${this.open ? 'open' : 'closed'}|${this.tags.join(',')}|${this.maxItems}`
      }
    }
    const t = tag('x-card')
    define(t, Card)
    document.body.innerHTML = `<${t} title="Hi" count="41" open tags='["a","b"]' max-items="3"></${t}>`
    const el = document.querySelector(t) as Card
    expect(text(el.shadowRoot)).toBe('Hi|42|open|a,b|3')
    expect(el.count).toBe(41)
    expect(el.open).toBe(true)
  })

  it('re-renders when props change (batched per microtask)', async () => {
    const renders = vi.fn()
    class Counter extends Component {
      static props = { count: { type: Number, default: 0 } }
      declare count: number
      render() {
        renders()
        return html`<button @click=${() => this.count++}>${this.count}</button>`
      }
    }
    const t = tag('x-counter')
    define(t, Counter)
    const el = document.createElement(t) as Counter
    document.body.append(el)
    expect(renders).toHaveBeenCalledTimes(1)

    el.count = 5
    el.count = 6
    expect(text(el.shadowRoot)).toBe('0') // not yet
    await tick()
    expect(text(el.shadowRoot)).toBe('6')
    expect(renders).toHaveBeenCalledTimes(2)

    el.shadowRoot!.querySelector('button')!.click()
    await tick()
    expect(text(el.shadowRoot)).toBe('7')
  })

  it('attribute changes update props; removing falls back to default', async () => {
    class Label extends Component {
      static props = { label: { type: String, default: 'none' } }
      declare label: string
      render() {
        return html`${this.label}`
      }
    }
    const t = tag('x-label')
    define(t, Label)
    const el = document.createElement(t) as Label
    document.body.append(el)
    el.setAttribute('label', 'set')
    await tick()
    expect(text(el.shadowRoot)).toBe('set')
    el.removeAttribute('label')
    await tick()
    expect(text(el.shadowRoot)).toBe('none')
  })

  it('reflects props to attributes when asked', () => {
    class Toggle extends Component {
      static props = { open: { type: Boolean, reflect: true }, size: { type: Number, reflect: true } }
      declare open: boolean
      declare size: number
    }
    const t = tag('x-toggle')
    define(t, Toggle)
    const el = document.createElement(t) as Toggle
    el.open = true
    el.size = 3
    expect(el.hasAttribute('open')).toBe(true)
    expect(el.getAttribute('size')).toBe('3')
    el.open = false
    expect(el.hasAttribute('open')).toBe(false)
  })

  it('local state with signals and external stores', async () => {
    const store = signal('global')
    class Stateful extends Component {
      local = signal(0)
      render() {
        return html`${store}:${this.local.value}`
      }
    }
    const t = tag('x-state')
    define(t, Stateful)
    const el = document.createElement(t) as Stateful
    document.body.append(el)
    expect(text(el.shadowRoot)).toBe('global:0')
    store.value = 'changed'
    el.local.value = 1
    await tick()
    expect(text(el.shadowRoot)).toBe('changed:1')
  })

  it('class-field defaults and properties set before upgrade are reactive', async () => {
    class Late extends Component {
      static props = { name: String }
      name = 'field-default'
      render() {
        return html`${this.name}`
      }
    }
    const t = tag('x-late')
    const early = document.createElement(t) as Late
    early.name = 'set-before-define'
    document.body.append(early)
    define(t, Late)
    expect(text(early.shadowRoot)).toBe('set-before-define')

    const el = document.createElement(t) as Late
    document.body.append(el)
    expect(text(el.shadowRoot)).toBe('field-default')
    el.name = 'updated'
    await tick()
    expect(text(el.shadowRoot)).toBe('updated')
  })

  it('a .prop given a new object on every render does not make the parent render again', async () => {
    class Child extends Component {
      static props = { data: { type: Object, attribute: false } }
      declare data: { n: number }
      render() {
        return html`<i>${this.data?.n}</i>`
      }
    }
    const child = tag('x-child')
    define(child, Child)
    const strings = Object.assign([`<${child} .data=`, `></${child}>`], {
      raw: [`<${child} .data=`, `></${child}>`],
    }) as TemplateStringsArray
    let renders = 0
    class Parent extends Component {
      render() {
        renders++
        return html(strings, { n: 1 }) // a fresh object each time
      }
    }
    const t = tag('x-parent')
    define(t, Parent)
    const el = document.createElement(t)
    document.body.append(el)
    await tick()
    await tick()
    await tick()
    expect(renders).toBe(1) // the parent didn't start following the child's prop
    expect(text(el.shadowRoot!.querySelector(child)!.shadowRoot)).toBe('1')
  })

  it('passes rich data to child components with .prop', async () => {
    class Item extends Component {
      static props = { user: { type: Object, attribute: false } }
      declare user: { name: string }
      render() {
        return html`<i>${this.user?.name}</i>`
      }
    }
    const child = tag('x-item')
    define(child, Item)
    // Tag names can't be interpolated, so build the parent template for this tag.
    const strings = Object.assign([`<ul>`, `</ul>`], { raw: [`<ul>`, `</ul>`] }) as TemplateStringsArray
    const itemStrings = Object.assign([`<${child} .user=`, `></${child}>`], {
      raw: [`<${child} .user=`, `></${child}>`],
    }) as TemplateStringsArray

    class List extends Component {
      users = signal([{ id: 1, name: 'Ada' }])
      render() {
        return html(strings, each(this.users.value, 'id', (u) => html(itemStrings, u)))
      }
    }
    const t = tag('x-list')
    define(t, List)
    const el = document.createElement(t) as List
    document.body.append(el)
    const items = () => [...el.shadowRoot!.querySelectorAll(child)].map((c) => text(c.shadowRoot))
    expect(items()).toEqual(['Ada'])
    el.users.value = [...el.users.value, { id: 2, name: 'Grace' }]
    await tick()
    expect(items()).toEqual(['Ada', 'Grace'])
  })

  it('light DOM rendering with static shadow = false', () => {
    class Light extends Component {
      static shadow = false
      render() {
        return html`<span class="light">in light dom</span>`
      }
    }
    const t = tag('x-light')
    define(t, Light)
    const el = document.createElement(t)
    document.body.append(el)
    expect(el.shadowRoot).toBeNull()
    expect(el.querySelector('.light')).not.toBeNull()
  })

  it('applies static styles to the shadow root', () => {
    class Styled extends Component {
      static styles = css`
        p {
          color: red;
        }
      `
      render() {
        return html`<p>styled</p>`
      }
    }
    const t = tag('x-styled')
    define(t, Styled)
    const el = document.createElement(t)
    document.body.append(el)
    const root = el.shadowRoot!
    const adopted = root.adoptedStyleSheets?.length ?? 0
    const inline = root.querySelector('style')?.textContent ?? ''
    expect(adopted > 0 || inline.includes('color: red')).toBe(true)
    expect(text(root)).toBe('styled')
  })

  it('static styles: an array is adopted in order, sharing one sheet per distinct string', () => {
    const base = css`p { margin: 0; }`
    class Card extends Component {
      // Annotated so subclasses can extend it with an array (see the README).
      static styles: ComponentStyles = [base, css`p { color: red; }`]
    }
    class Plain extends Component {
      static styles = base // a single string still works
    }
    class Wide extends Card {
      static styles = [Card.styles, '', [css`p { padding: 0; }`]] // nested arrays flatten; empty strings are skipped
    }
    class Bare extends Component {
      static styles = []
    }
    const make = (ctor: CustomElementConstructor) => {
      const t = tag('x-sheet')
      define(t, ctor)
      const el = document.createElement(t)
      document.body.append(el)
      return el.shadowRoot!.adoptedStyleSheets
    }
    const card = make(Card)
    const plain = make(Plain)
    const wide = make(Wide)
    expect(card).toHaveLength(2)
    expect(plain).toHaveLength(1)
    expect(plain[0]).toBe(card[0]) // the same string, the same sheet
    expect(wide).toHaveLength(3)
    expect([wide[0], wide[1]]).toEqual([card[0], card[1]])
    expect(new Set([...card, ...wide]).size).toBe(3)
    expect(make(Bare)).toHaveLength(0)
  })

  it('lifecycle: mounted (with cleanup), updated, unmounted; stops rendering when detached', async () => {
    const log: string[] = []
    class Life extends Component {
      static props = { v: { type: Number, default: 0 } }
      declare v: number
      render() {
        log.push(`render ${this.v}`)
        return html`${this.v}`
      }
      mounted() {
        log.push('mounted')
        return () => log.push('cleanup')
      }
      updated() {
        log.push('updated')
      }
      unmounted() {
        log.push('unmounted')
      }
    }
    const t = tag('x-life')
    define(t, Life)
    const el = document.createElement(t) as Life
    document.body.append(el)
    el.v = 1
    await tick()
    el.remove()
    el.v = 2
    await tick()
    expect(log).toEqual(['render 0', 'updated', 'mounted', 'render 1', 'updated', 'cleanup', 'unmounted'])

    document.body.append(el) // reconnect renders the latest value
    expect(text(el.shadowRoot)).toBe('2')
  })

  it('a failed first render is reported; mounted() still runs and a later change renders', async () => {
    const report = vi.fn()
    vi.stubGlobal('reportError', report)
    try {
      const ready = signal(false)
      const log: string[] = []
      class Flaky extends Component {
        render() {
          if (!ready.value) throw new Error('not ready')
          return html`ready`
        }
        mounted() {
          log.push('mounted')
        }
      }
      const t = tag('x-flaky')
      define(t, Flaky)
      const el = document.createElement(t)
      document.body.append(el)
      expect(report).toHaveBeenCalledOnce()
      expect(log).toEqual(['mounted'])
      ready.value = true
      await tick()
      expect(text(el.shadowRoot)).toBe('ready')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the fallback <style> when a failed first render recovers', async () => {
    // Load a fresh copy of the library with constructable stylesheets hidden, so it uses the <style> fallback.
    let owner = CSSStyleSheet.prototype
    while (!Object.hasOwn(owner, 'replaceSync')) owner = Object.getPrototypeOf(owner)
    const replaceSync = Object.getOwnPropertyDescriptor(owner, 'replaceSync')!
    delete (owner as any).replaceSync
    vi.resetModules()
    const m = await import('../mini').finally(() => Object.defineProperty(owner, 'replaceSync', replaceSync))
    vi.stubGlobal('reportError', () => {})
    try {
      const ready = m.signal(false)
      class FlakyStyled extends m.Component {
        static styles = m.css`p { color: red; }`
        render() {
          if (!ready.value) throw new Error('not ready')
          return m.html`<p>ready</p>`
        }
      }
      const t = tag('x-flaky-styled')
      m.define(t, FlakyStyled)
      const el = document.createElement(t)
      document.body.append(el)
      const root = el.shadowRoot!
      expect(root.adoptedStyleSheets).toHaveLength(0)
      expect(root.querySelector('style[data-mini]')).not.toBeNull()
      ready.value = true
      await m.tick()
      expect(root.querySelector('style[data-mini]')?.textContent).toContain('color: red')
      expect(text(root)).toContain('ready')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('without constructable stylesheets, each string gets its own <style>, in order', async () => {
    let owner = CSSStyleSheet.prototype
    while (!Object.hasOwn(owner, 'replaceSync')) owner = Object.getPrototypeOf(owner)
    const replaceSync = Object.getOwnPropertyDescriptor(owner, 'replaceSync')!
    delete (owner as any).replaceSync
    vi.resetModules()
    const m = await import('../mini').finally(() => Object.defineProperty(owner, 'replaceSync', replaceSync))
    const base = m.css`p { margin: 0; }`
    class Card extends m.Component {
      static styles = [base, [m.css`p { color: red; }`]]
      render() {
        return m.html`<p>x</p>`
      }
    }
    class Bare extends m.Component {
      static styles = []
      render() {
        return m.html`<p>x</p>`
      }
    }
    const t = tag('x-fallback-card')
    m.define(t, Card)
    const u = tag('x-fallback-bare')
    m.define(u, Bare)
    document.body.innerHTML = `<${t}></${t}><${u}></${u}>`
    const styles = [...document.querySelector(t)!.shadowRoot!.querySelectorAll('style')]
    expect(styles.map((st) => st.textContent)).toEqual(['p { margin: 0; }', 'p { color: red; }'])
    expect(document.querySelector(u)!.shadowRoot!.querySelector('style')).toBeNull()
  })

  it('does not lose updates when reconnected with an old render pending', async () => {
    class Counter extends Component {
      count = signal(0)
      render() {
        return html`${this.count.value}`
      }
    }
    const t = tag('x-reconnect')
    define(t, Counter)
    const el = document.createElement(t) as Counter
    document.body.append(el)
    el.count.value = 1
    el.remove()
    document.body.append(el)
    el.count.value = 2
    await tick()
    expect(text(el.shadowRoot)).toBe('2')
  })

  it('emit() dispatches bubbling composed events', () => {
    class Emitter extends Component {
      fire() {
        this.emit('picked', { id: 7 })
      }
    }
    const t = tag('x-emit')
    define(t, Emitter)
    const el = document.createElement(t) as Emitter
    document.body.append(el)
    const handler = vi.fn()
    document.body.addEventListener('picked', handler)
    el.fire()
    expect(handler).toHaveBeenCalledOnce()
    expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual({ id: 7 })
  })

  it('event handlers in templates get the component as `this`', () => {
    class Self extends Component {
      clicked = 0
      onClick() {
        this.clicked++
      }
      render() {
        return html`<button @click=${this.onClick}>b</button>`
      }
    }
    const t = tag('x-self')
    define(t, Self)
    const el = document.createElement(t) as Self
    document.body.append(el)
    el.shadowRoot!.querySelector('button')!.click()
    expect(el.clicked).toBe(1)
  })

  it('a first render that fails inside the template is retried by a later change', async () => {
    const report = vi.fn()
    vi.stubGlobal('reportError', report)
    try {
      const user = signal<{ profile: { name: string } | null }>({ profile: null })
      class Profile extends Component {
        render() {
          // Throws while the template is filled in (a row's view), not in render() itself.
          return html`<section>${each([user.value], () => 1, (u) => html`<b>${u.profile!.name}</b>`)}</section>`
        }
      }
      const t = tag('x-profile')
      define(t, Profile)
      const el = document.createElement(t)
      document.body.append(el)
      expect(report).toHaveBeenCalledOnce()
      user.value = { profile: { name: 'Ada' } }
      await tick()
      expect(report).toHaveBeenCalledOnce()
      expect(text(el.shadowRoot)).toBe('Ada')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('unmounted() and the mounted cleanup do not subscribe the parent that removed the element', async () => {
    const show = signal(true)
    const store = signal(0)
    const renders = vi.fn()
    class Child extends Component {
      render() {
        return html`child`
      }
      mounted() {
        return () => void store.value
      }
      unmounted() {
        void store.value // e.g. saving or logging state on teardown
      }
    }
    const child = tag('x-teardown')
    define(child, Child)
    class Parent extends Component {
      render() {
        renders()
        return html`${when(show.value, () => document.createElement(child))}`
      }
    }
    const t = tag('x-teardown-parent')
    define(t, Parent)
    document.body.append(document.createElement(t))
    show.value = false // the parent's render removes the child
    await tick()
    expect(renders).toHaveBeenCalledTimes(2)
    store.value++
    await tick()
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('does not re-render when a computed it reads gives the same result', async () => {
    const cart = signal<string[]>([])
    const hasItems = computed(() => cart.value.length > 0)
    const renders = vi.fn()
    const updated = vi.fn()
    class Badge extends Component {
      render() {
        renders()
        return html`${hasItems.value ? 'items' : 'empty'}`
      }
      updated() {
        updated()
      }
    }
    const t = tag('x-badge')
    define(t, Badge)
    const el = document.createElement(t)
    document.body.append(el)
    cart.value = ['a']
    await tick()
    expect(text(el.shadowRoot)).toBe('items')
    cart.value = ['a', 'b']
    await tick()
    cart.value = ['a', 'b', 'c']
    await tick()
    expect(renders).toHaveBeenCalledTimes(2)
    expect(updated).toHaveBeenCalledTimes(2)
    cart.value = []
    await tick()
    expect(text(el.shadowRoot)).toBe('empty')
  })

  it('a subclass with its own static props keeps the props of its parent', async () => {
    class Base extends Component {
      static props: Record<string, PropDef> = { label: String, size: { type: Number, default: 1 } }
      declare label: string
      declare size: number
    }
    class Sub extends Base {
      static props = { extra: String, size: { type: Number, default: 2 } }
      declare extra: string
      render() {
        return html`${this.label}|${this.size}|${this.extra}`
      }
    }
    const t = tag('x-sub')
    define(t, Sub)
    document.body.innerHTML = `<${t} label="hi" extra="more"></${t}>`
    const el = document.querySelector(t) as Sub
    expect(text(el.shadowRoot)).toBe('hi|2|more')
    el.label = 'changed'
    await tick()
    expect(text(el.shadowRoot)).toBe('changed|2|more')
    expect((Sub as typeof Component).observedAttributes.sort()).toEqual(['extra', 'label', 'size'])
  })
})
