import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { behavior, config, start, swap, trigger } from '../mini'
import { echo, events, waitFor } from './helpers'

let stop: () => void
beforeAll(() => {
  stop = start()
})
afterAll(() => stop())
afterEach(() => {
  document.body.replaceChildren()
  config.csrf = { header: 'X-CSRF-Token', meta: 'csrf-token' }
  document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

it('swaps a real 422 validation form in place, then the success reply', async () => {
  document.body.innerHTML = `
    <div id="modal"><form id="vform" action="/test-api/validate" method="post" data-fetch
      data-target="#vform" data-swap="outerHTML" data-swap-error="422"><input name="name"><button>Save</button></form></div>`
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => expect(document.querySelector('#modal .error')?.textContent).toBe('Name is required'))
  // The swapped-in form works immediately.
  await userEvent.type(document.querySelector('#vform input')!, 'Ada')
  await userEvent.click(document.querySelector('#vform button')!)
  await waitFor(() => expect(document.querySelector('#modal .ok')?.textContent).toBe('Saved Ada'))
})

it('activates behaviors inside swapped HTML', async () => {
  const mounted: string[] = []
  behavior('echo-seen', (el) => {
    mounted.push(el.tagName)
  })
  document.body.innerHTML = `<button data-get="/test-api/echo" data-target="#out">Load</button><div id="out"></div>`
  // The echo reply contains <pre data-echo>; tag it as a behavior host after the swap.
  document.addEventListener('mini:after', () => document.querySelector('[data-echo]')!.setAttribute('data-behavior', 'echo-seen'), { once: true })
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => expect(mounted).toEqual(['PRE']))
})

it('sends the CSRF token from a real cookie, URL-decoded', async () => {
  document.cookie = 'XSRF-TOKEN=a%2Bb%3D%3D; path=/'
  config.csrf = { cookie: 'XSRF-TOKEN', header: 'X-XSRF-TOKEN' }
  document.body.innerHTML = `<button data-post="/test-api/echo" data-target="#out">Post</button><div id="out"></div>`
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => echo())
  expect(echo()).toMatchObject({ method: 'POST', xsrf: 'a+b==', csrf: null })
})

it('refuses a relative POST that resolves cross-origin through the document base URL', async () => {
  const base = Object.assign(document.createElement('base'), { href: 'https://example.com/' })
  const token = Object.assign(document.createElement('meta'), { name: 'csrf-token', content: 'secret' })
  document.head.prepend(base, token)
  document.body.innerHTML = '<button data-post="/save">Save</button>'
  // The browser's own URL resolution and Headers, without sending anything.
  const sent: Request[] = []
  const spy = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    sent.push(new Request(input, init))
    return new Response('ok')
  })
  try {
    expect(new Request('/save').url).toBe('https://example.com/save')
    await trigger(document.querySelector('button')!)
    expect(sent).toEqual([])
  } finally {
    spy.mockRestore()
    base.remove()
    token.remove()
  }
})

it('refuses a cross-origin POST before anything is sent', async () => {
  const seen = events('mini:error', 'mini:before')
  document.body.innerHTML = `<button data-post="https://example.com/steal" data-target="#out">Post</button><div id="out"></div>`
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => expect(seen.map((e) => e.type)).toEqual(['mini:error']))
  expect(String(seen[0].detail.error)).toMatch(/cross-origin/)
  seen.off()
})

it('a real HTTP redirect is detected; cancelling mini:redirect swaps the reply', async () => {
  document.body.innerHTML = `<button data-get="/test-api/private" data-target="#out">Go</button><div id="out"></div>`
  const button = document.querySelector('button')!
  const redirects: string[] = []
  button.addEventListener('mini:redirect', (e) => {
    redirects.push(new URL((e as CustomEvent).detail.url).pathname)
    e.preventDefault()
  })
  await userEvent.click(button)
  await waitFor(() => expect(document.querySelector('#out h1')?.textContent).toBe('Login page'))
  expect(redirects).toEqual(['/test-api/login'])
})

/** Load a /test-api page in an iframe, so a full-page navigation doesn't unload the test runner. */
async function frame(src: string) {
  const iframe = document.createElement('iframe')
  iframe.src = src
  document.body.append(iframe)
  await waitFor(() => expect((iframe.contentWindow as any)?.ready).toBe(true), 5000)
  return iframe
}

it('an expired session (302 to login) navigates the whole page, for data-* requests', async () => {
  const iframe = await frame('/test-api/page/redirect')
  iframe.contentDocument!.getElementById('go')!.click()
  await waitFor(() => expect(iframe.contentWindow!.location.pathname).toBe('/test-api/login'), 5000)
  expect(iframe.contentDocument!.querySelector('h1')!.textContent).toBe('Login page')
})

it('an expired session navigates the whole page, for api calls', async () => {
  const iframe = await frame('/test-api/page/redirect')
  const win = iframe.contentWindow as any
  const error = await win.mini.api.get('/test-api/private').catch((e: Error) => e)
  expect(error.name).toBe('ApiError')
  await waitFor(() => expect(iframe.contentWindow!.location.pathname).toBe('/test-api/login'), 5000)
})

it('polls a real endpoint until the reply drops "every"', async () => {
  const key = String(Math.random())
  document.body.innerHTML = `<div id="status" data-get="/test-api/poll?key=${key}&until=3" data-target="this"
    data-swap="outerHTML" data-trigger="load, every 50ms"></div>`
  await waitFor(() => expect(document.getElementById('status')!.textContent).toBe('ready 3'))
  await new Promise((r) => setTimeout(r, 200))
  const count = await (await fetch(`/test-api/count?key=poll:${key}`)).text()
  expect(count).toBe('3')
  expect(document.getElementById('status')!.textContent).toBe('ready 3')
})

it('out-of-band swaps append table rows and update a count from one reply', () => {
  document.body.innerHTML = `<p id="msg"></p><table><tbody id="rows"><tr><td>1</td></tr></tbody></table><span id="count">1</span>`
  swap(
    '#msg',
    `Added
     <tbody id="rows" data-swap-oob="beforeend"><tr><td>2</td></tr></tbody>
     <span id="count" data-swap-oob>2</span>`,
  )
  expect(document.getElementById('msg')!.textContent!.trim()).toBe('Added')
  expect([...document.querySelectorAll('#rows td')].map((td) => td.textContent)).toEqual(['1', '2'])
  expect(document.getElementById('count')!.textContent).toBe('2')
})

it('real Back and Forward restore the content, title, scroll position and focus', async () => {
  const original = location.href
  history.replaceState(null, '', '/test-api/page/1')
  const h1 = () => document.querySelector('#main h1')?.textContent
  try {
    document.body.innerHTML = `<main id="main"><h1>Page 1</h1><div style="height:3000px"></div>
      <a id="next" href="/test-api/page/2" data-fetch data-target="#main" data-push-url>next</a></main>`
    scrollTo(0, 1500)
    document.getElementById('next')!.click()
    await waitFor(() => expect(h1()).toBe('Page 2'))
    expect(location.pathname).toBe('/test-api/page/2')
    expect(document.title).toBe('Page 2')
    expect(document.activeElement?.id).toBe('main')
    expect(Math.abs(document.getElementById('main')!.getBoundingClientRect().top)).toBeLessThan(1) // brought into view

    history.back()
    await waitFor(() => expect(h1()).toBe('Page 1'))
    expect(location.pathname).toBe('/test-api/page/1')
    expect(document.title).toBe('Page 1')
    await waitFor(() => expect(scrollY).toBe(1500))
    expect(document.activeElement?.id).toBe('main')

    history.forward()
    await waitFor(() => expect(h1()).toBe('Page 2'))
    expect(location.pathname).toBe('/test-api/page/2')
  } finally {
    history.replaceState(null, '', original)
  }
})
