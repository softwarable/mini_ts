import { afterEach, expect, it } from 'vitest'
import { html, render } from '../mini'

// Template parsing that happy-dom's HTML parser gets wrong.

afterEach(() => document.body.replaceChildren())

it('a "<" in text right before a value stays text (not mistaken for a tag name)', () => {
  const root = document.createElement('div')
  render(html`<p>a <${5} b</p>`, root)
  expect(root.querySelector('p')!.textContent).toBe('a <5 b')
})
