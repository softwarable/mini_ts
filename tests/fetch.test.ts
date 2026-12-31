import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, behavior, config, resource, signal, start, swap, tick, trigger } from '../mini'

type Handler = (req: Request) => Response | Promise<Response>
let handler: Handler
let requests: Request[]
let stop: () => void

const htmlRes = (body: string, init: ResponseInit = {}) =>
  new Response(body, { ...init, headers: { 'Content-Type': 'text/html', ...(init.headers as object) } })
const jsonRes = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } })

/** Replace window.location with a same-origin fake that records navigations. */
function stubLocation(): string[] {
  const assigned: string[] = []
  const real = new URL(location.href)
  const loc = { origin: real.origin, toString: () => real.href }
  Object.defineProperty(loc, 'href', { set: (v: string) => assigned.push(v), get: () => real.href })
  vi.stubGlobal('location', loc)
  return assigned
}

/** Wait until pending fetches have settled and the DOM has been updated. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick()
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  requests = []
  handler = () => htmlRes('ok')
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(new URL(String(input), 'http://localhost/'), init)
    requests.push(req)
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    return handler(req)
  })
  stop = start()
})

const defaultConfirm = config.confirm

afterEach(() => {
  stop()
  vi.unstubAllGlobals()
  config.confirm = defaultConfirm
  config.headers = {}
  config.baseUrl = ''
  config.csrf = { header: 'X-CSRF-Token', meta: 'csrf-token' }
  document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('data-get / data-post', () => {
  it('click loads HTML into the target', async () => {
    handler = () => htmlRes('<li>Ada</li><li>Grace</li>')
    document.body.innerHTML = `<button data-get="/users" data-target="#list">Load</button><ul id="list"></ul>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(document.querySelector('#list')!.innerHTML).toBe('<li>Ada</li><li>Grace</li>')
    const req = requests[0]
    expect(req.method).toBe('GET')
    expect(new URL(req.url).pathname).toBe('/users')
    expect(req.headers.get('X-Mini-Request')).toBe('true')
    expect(req.headers.get('X-Mini-Target')).toBe('list')
  })

  it('submits forms with urlencoded body and CSRF token, preventing native submit', async () => {
    document.head.innerHTML = '<meta name="csrf-token" content="tok123">'
    handler = async (req) => htmlRes(`<p>saved ${(await req.text()).replace(/&/g, ' ')}</p>`)
    document.body.innerHTML = `
      <form data-post="/save" data-target="#out">
        <input name="name" value="Ada">
        <input type="checkbox" name="admin" value="1" checked>
        <button name="intent" value="publish">Save</button>
      </form>
      <div id="out"></div>`
    await tick()
    const form = document.querySelector('form')!
    const ev = new Event('submit', { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'submitter', { value: form.querySelector('button') })
    form.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    await settle()
    expect(document.querySelector('#out')!.textContent).toBe('saved name=Ada admin=1 intent=publish')
    expect(requests[0].headers.get('X-CSRF-Token')).toBe('tok123')
    expect(requests[0].headers.get('Content-Type')).toContain('application/x-www-form-urlencoded')
  })

  it('GET forms send fields as query params; data-vals adds values', async () => {
    document.body.innerHTML = `
      <form data-get="/search?x=1" data-vals='{"page":2}'><input name="q" value="hi there"></form>`
    await tick()
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    const url = new URL(requests[0].url)
    expect(url.searchParams.get('x')).toBe('1')
    expect(url.searchParams.get('q')).toBe('hi there')
    expect(url.searchParams.get('page')).toBe('2')
  })

  it('swap modes: outerHTML, beforeend, afterbegin, delete', async () => {
    handler = (req) => htmlRes(`<b>${new URL(req.url).pathname.slice(1)}</b>`)
    document.body.innerHTML = `
      <div id="box"><i>old</i></div>
      <button id="a" data-get="/end" data-target="#box" data-swap="beforeend"></button>
      <button id="b" data-get="/begin" data-target="#box" data-swap="afterbegin"></button>
      <button id="c" data-get="/outer" data-target="#box" data-swap="outerHTML"></button>`
    await tick()
    for (const id of ['a', 'b']) {
      document.getElementById(id)!.click()
      await settle()
    }
    expect(document.getElementById('box')!.innerHTML).toBe('<b>begin</b><i>old</i><b>end</b>')
    document.getElementById('c')!.click()
    await settle()
    expect(document.getElementById('box')).toBeNull()
    expect(document.body.innerHTML).toContain('<b>outer</b>')
  })

  it('data-target supports this / closest / find', async () => {
    handler = () => htmlRes('new')
    document.body.innerHTML = `
      <div class="card"><button data-get="/x" data-target="closest .card">b</button></div>
      <section data-get="/y" data-target="find .slot"><span class="slot"></span><a id="go">go</a></section>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(document.querySelector('.card')!.textContent).toBe('new')
    document.getElementById('go')!.click()
    await settle()
    expect(document.querySelector('.slot')!.textContent).toBe('new')
  })

  it('data-select picks part of the response', async () => {
    handler = () => htmlRes('<html><body><nav>skip</nav><main id="content"><p>main</p></main></body></html>')
    document.body.innerHTML = `<a href="/page" data-get="/page" data-select="#content" data-target="#slot">x</a><div id="slot"></div>`
    await tick()
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
    document.querySelector('a')!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    await settle()
    expect(document.getElementById('slot')!.innerHTML).toBe('<main id="content"><p>main</p></main>')
  })

  it('debounces with data-trigger="input delay:…" and aborts stale requests', async () => {
    vi.useFakeTimers()
    try {
      document.body.innerHTML = `<input name="q" data-get="/search" data-trigger="input delay:200ms" data-target="#r"><div id="r"></div>`
      await vi.advanceTimersByTimeAsync(0)
      const input = document.querySelector('input')!
      for (const v of ['a', 'ab', 'abc']) {
        input.value = v
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(50)
      }
      await vi.advanceTimersByTimeAsync(300)
      expect(requests.length).toBe(1)
      expect(new URL(requests[0].url).searchParams.get('q')).toBe('abc')
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a delayed request when its element is removed', async () => {
    document.body.innerHTML = '<button data-post="/save" data-trigger="click delay:30ms">Save</button>'
    await tick()
    const button = document.querySelector('button')!
    button.click()
    button.remove()
    await new Promise((r) => setTimeout(r, 60))
    expect(requests.length).toBe(0)
  })

  it('a newer request for the same element wins', async () => {
    const gates: ((r: Response) => void)[] = []
    handler = () => new Promise((resolve) => gates.push(resolve))
    document.body.innerHTML = `<button data-get="/n" data-target="#t">b</button><div id="t"></div>`
    await tick()
    const button = document.querySelector('button')!
    button.click()
    button.click()
    await tick()
    expect(requests[0].signal.aborted).toBe(true)
    gates[1]?.(htmlRes('second'))
    gates[0]?.(htmlRes('first'))
    await settle()
    expect(document.getElementById('t')!.textContent).toBe('second')
  })

  it('load trigger fires on insert; data-loading is set while in flight', async () => {
    let release!: () => void
    handler = () => new Promise((r) => (release = () => r(htmlRes('loaded'))))
    const div = document.createElement('div')
    div.innerHTML = '<section data-get="/lazy" data-trigger="load">…</section>'
    document.body.append(div)
    await tick()
    const section = document.querySelector('section')!
    expect(section.hasAttribute('data-loading')).toBe(true)
    release()
    await settle()
    expect(section.textContent).toBe('loaded')
    expect(section.hasAttribute('data-loading')).toBe(false)
    expect(requests.length).toBe(1)
  })

  it('emits mini:error on HTTP errors and leaves the target untouched', async () => {
    handler = () => htmlRes('nope', { status: 500 })
    document.body.innerHTML = `<button data-get="/fail" data-target="#t">b</button><div id="t">keep</div>`
    await tick()
    const onError = vi.fn()
    document.addEventListener('mini:error', onError)
    document.querySelector('button')!.click()
    await settle()
    expect(onError).toHaveBeenCalledOnce()
    expect(document.getElementById('t')!.textContent).toBe('keep')
  })

  it('mini:before can cancel; data-confirm asks first', async () => {
    document.body.innerHTML = `
      <button id="a" data-get="/a">a</button>
      <button id="b" data-get="/b" data-confirm="Sure?">b</button>`
    await tick()
    document.getElementById('a')!.addEventListener('mini:before', (e) => e.preventDefault())
    document.getElementById('a')!.click()
    vi.stubGlobal('confirm', () => false)
    document.getElementById('b')!.click()
    await settle()
    expect(requests.length).toBe(0)
  })

  it('activates behaviors inside swapped content', async () => {
    const setup = vi.fn()
    behavior('fresh', setup)
    handler = () => htmlRes('<div data-behavior="fresh"></div>')
    document.body.innerHTML = `<button data-get="/x" data-target="#t">b</button><div id="t"></div>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(setup).toHaveBeenCalledOnce()
  })

  it('trigger() and swap() work programmatically', async () => {
    handler = () => htmlRes('<b>manual</b>')
    document.body.innerHTML = `<div id="t" data-get="/m"></div><p id="p"></p>`
    await trigger(document.getElementById('t')!)
    expect(document.getElementById('t')!.innerHTML).toBe('<b>manual</b>')
    swap('#p', '<i>1</i><i>2</i><span>no</span>', 'innerHTML', 'i')
    expect(document.getElementById('p')!.innerHTML).toBe('<i>1</i><i>2</i>')
  })

  it('follows X-Mini-Redirect', async () => {
    const assigned = stubLocation()
    handler = () => htmlRes('', { headers: { 'X-Mini-Redirect': '/login' } })
    document.body.innerHTML = `<div id="t" data-post="/x"></div>`
    await trigger(document.getElementById('t')!)
    expect(assigned).toEqual(['/login'])
  })
})

describe('input buttons', () => {
  it('data-get on an input button defaults to click, other inputs still to change', async () => {
    for (const type of ['button', 'submit', 'reset', 'image']) {
      requests = []
      document.body.innerHTML = `<input type="${type}" data-get="/x" data-target="#out"><div id="out"></div>`
      await tick()
      document.querySelector('input')!.click()
      await settle()
      expect(requests.length, type).toBe(1)
    }
    requests = []
    document.body.innerHTML = `<input type="checkbox" data-get="/x" data-target="#out"><div id="out"></div>`
    await tick()
    const box = document.querySelector('input')!
    box.click() // one click fires click and change: only change counts
    await settle()
    expect(requests.length).toBe(1)
  })

  it('an input button that posts its form sends its own name and value, once', async () => {
    for (const type of ['button', 'submit']) {
      requests = []
      document.body.innerHTML = `<form><input name="a" value="1"><input type="${type}" name="op" value="save" data-post="/x" data-target="#out"></form><div id="out"></div>`
      await tick()
      document.querySelector<HTMLInputElement>('[name=op]')!.click()
      await settle()
      expect(requests).toHaveLength(1)
      expect(await requests[0].text(), type).toBe('a=1&op=save')
    }
  })
})

describe('204 No Content', () => {
  it('leaves the target as it is and reports swapped: false', async () => {
    handler = () => new Response(null, { status: 204 })
    document.body.innerHTML = `<button data-post="/like">Like</button>`
    const button = document.querySelector('button')!
    let detail: { swapped: boolean } | undefined
    button.addEventListener('mini:after', (e) => (detail = (e as CustomEvent).detail))
    await trigger(button)
    expect(button.textContent).toBe('Like')
    expect(detail!.swapped).toBe(false)
    // An empty 200 still clears the target, as before.
    handler = () => htmlRes('')
    await trigger(button)
    expect(button.textContent).toBe('')
  })

  it('still removes the target for data-swap="delete" and "outerHTML"', async () => {
    handler = () => new Response(null, { status: 204 })
    for (const mode of ['delete', 'outerHTML']) {
      document.body.innerHTML = `<ul><li><button data-delete="/items/1" data-target="closest li" data-swap="${mode}">x</button></li></ul>`
      let detail: { swapped: boolean } | undefined
      document.addEventListener('mini:after', (e) => (detail = (e as CustomEvent).detail), { once: true })
      await trigger(document.querySelector('button')!)
      expect(document.querySelector('li')).toBeNull()
      expect(detail!.swapped).toBe(true)
    }
  })
})

describe('X-Mini-Target', () => {
  it('percent-encodes an id that a header cannot carry', async () => {
    document.body.innerHTML = `<button data-get="/x" data-target="#результат">go</button><div id="результат"></div>`
    await trigger(document.querySelector('button')!)
    expect(requests[0].headers.get('X-Mini-Target')).toBe(encodeURIComponent('результат'))
    expect(document.getElementById('результат')!.textContent).toBe('ok')
  })
})

describe('api', () => {
  it('GET parses JSON and supports query params and baseUrl', async () => {
    config.baseUrl = '/api'
    handler = () => jsonRes([{ id: 1 }])
    const data = await api.get<{ id: number }[]>('/users', { query: { q: 'a b', page: 2, skip: null } })
    expect(data).toEqual([{ id: 1 }])
    const url = new URL(requests[0].url)
    expect(url.pathname).toBe('/api/users')
    expect(url.search).toBe('?q=a+b&page=2')
    expect(requests[0].headers.get('Accept')).toBe('application/json')
  })

  it('POST sends JSON with CSRF and global headers', async () => {
    document.head.innerHTML = '<meta name="csrf-token" content="t0k">'
    config.headers = { 'X-App': 'mini' }
    handler = async (req) => jsonRes({ got: await req.json() }, { status: 201 })
    const res = await api.post('/users', { name: 'Ada' })
    expect(res).toEqual({ got: { name: 'Ada' } })
    const req = requests[0]
    expect(req.headers.get('Content-Type')).toBe('application/json')
    expect(req.headers.get('X-CSRF-Token')).toBe('t0k')
    expect(req.headers.get('X-App')).toBe('mini')
  })

  it('keeps headers passed as a Headers object', async () => {
    await api.get('/x', { headers: new Headers({ Authorization: 'Bearer test' }) })
    expect(requests[0].headers.get('Authorization')).toBe('Bearer test')
  })

  it('throws ApiError with parsed body on failure', async () => {
    handler = () => jsonRes({ errors: { name: 'required' } }, { status: 422 })
    const err = (await api.post("/users", {}).catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(422)
    expect(err.data).toEqual({ errors: { name: 'required' } })
  })

  it('sends binary bodies as-is instead of JSON-encoding them', async () => {
    handler = async (req) => jsonRes([...new Uint8Array(await req.arrayBuffer())])
    expect(await api.post('/bin', new Uint8Array([1, 2, 3]))).toEqual([1, 2, 3])
    expect(await api.put('/bin', new DataView(new Uint8Array([4, 5]).buffer))).toEqual([4, 5])
    expect(await api.patch('/bin', new Uint8Array([6]).buffer)).toEqual([6])
    for (const req of requests) expect(req.headers.get('Content-Type')).not.toBe('application/json')
    // Streaming uploads need `duplex: 'half'`, passed through like any other fetch option.
    handler = async (req) => new Response(await req.text(), { headers: { 'Content-Type': 'text/plain' } })
    const stream = new Blob(['streamed']).stream()
    expect(await api.post('/stream', stream, { duplex: 'half' })).toBe('streamed')
  })

  it('absolute URLs skip baseUrl, in any case and protocol-relative', async () => {
    config.baseUrl = '/api'
    await api.get('HTTPS://other.example/a')
    await api.get('//cdn.example/b')
    await api.get('/c')
    expect(requests.map((r) => r.url)).toEqual([
      'https://other.example/a',
      `${location.protocol}//cdn.example/b`,
      `${location.origin}/api/c`,
    ])
  })

  it('an empty JSON body is undefined, not a parse error', async () => {
    handler = () => new Response('', { headers: { 'Content-Type': 'application/json' } })
    expect(await api.post('/x', {})).toBeUndefined()
    handler = () => new Response('', { status: 500, headers: { 'Content-Type': 'application/json' } })
    const err = (await api.get('/x').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.data).toBeUndefined()
  })

  it('an error reply whose JSON body does not parse is still an ApiError', async () => {
    handler = () => new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'application/json' } })
    const err = (await api.get('/x').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(502)
    expect(err.data).toBe('Bad Gateway')
    // A successful reply with broken JSON is still a parse error.
    handler = () => new Response('{', { headers: { 'Content-Type': 'application/json' } })
    expect(await api.get('/x').catch((e: unknown) => e)).toBeInstanceOf(SyntaxError)
  })

  it('handles 204 and text responses', async () => {
    handler = () => new Response(null, { status: 204 })
    expect(await api.delete('/x')).toBeUndefined()
    handler = () => new Response('plain', { headers: { 'Content-Type': 'text/plain' } })
    expect(await api.get('/x')).toBe('plain')
  })
})

describe('resource', () => {
  it('exposes data/loading/error signals and refetches when tracked signals change', async () => {
    handler = (req) => jsonRes([new URL(req.url).searchParams.get('q')])
    const q = signal('a')
    const r = resource((s) => api.get<string[]>('/search', { query: { q: q.value }, signal: s }))
    expect(r.loading.value).toBe(true)
    await settle()
    expect(r.loading.value).toBe(false)
    expect(r.data.value).toEqual(['a'])
    q.value = 'b'
    await settle()
    expect(r.data.value).toEqual(['b'])
    expect(requests.length).toBe(2)
    r.dispose()
  })

  it('refreshes conditional dependencies on reload', async () => {
    let useB = false
    const a = signal('a')
    const b = signal('b')
    const r = resource(async () => (useB ? b.value : a.value))
    await tick()
    useB = true
    await r.reload()
    b.value = 'new b'
    await tick()
    expect(r.data.value).toBe('new b')
    r.dispose()
  })

  it('ignores a result that arrives after dispose, even if the fetcher ignores the abort signal', async () => {
    let resolve!: (v: string) => void
    const r = resource(() => new Promise<string>((res) => (resolve = res)))
    r.dispose()
    resolve('late')
    await settle()
    expect(r.data.value).toBeUndefined()
  })

  it('ignores an error that arrives after dispose', async () => {
    let reject!: (e: Error) => void
    const r = resource(() => new Promise<string>((_, rej) => (reject = rej)))
    r.dispose()
    reject(new Error('late'))
    await settle()
    expect(r.error.value).toBe(null)
  })

  it('captures errors and keeps the previous data', async () => {
    let fail = false
    handler = () => (fail ? jsonRes({}, { status: 500 }) : jsonRes('ok'))
    const r = resource(() => api.get<string>('/x'))
    await settle()
    fail = true
    await r.reload()
    expect(r.error.value).toBeInstanceOf(ApiError)
    expect(r.data.value).toBe('ok')
    expect(r.loading.value).toBe(false)
  })
})

/** Make a Response look like fetch() followed a redirect to `url`. */
function redirected(url: string, res: Response): Response {
  Object.defineProperty(res, 'redirected', { value: true })
  Object.defineProperty(res, 'url', { value: new URL(url, location.href).href })
  return res
}

const submit = (form: HTMLFormElement, submitter?: Element) => {
  const ev = new Event('submit', { bubbles: true, cancelable: true })
  if (submitter) Object.defineProperty(ev, 'submitter', { value: submitter })
  form.dispatchEvent(ev)
  return ev
}

describe('CSRF', () => {
  const cookieCsrf = () => {
    config.csrf = { cookie: 'XSRF-TOKEN', header: 'X-XSRF-TOKEN' }
    document.cookie = 'XSRF-TOKEN=abc%3D%3D; path=/'
  }

  it('reads a URL-encoded cookie and sends it in the configured header', async () => {
    cookieCsrf()
    document.body.innerHTML = `<button data-post="/save">b</button>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    await api.patch('/items/1', { a: 1 })
    for (const req of requests) {
      expect(req.headers.get('X-XSRF-TOKEN')).toBe('abc==')
      expect(req.headers.get('X-CSRF-Token')).toBeNull()
    }
    expect(requests.length).toBe(2)
  })

  it('falls back to the meta tag when the cookie is missing', async () => {
    config.csrf = { cookie: 'XSRF-TOKEN', meta: 'csrf-token', header: 'X-XSRF-TOKEN' }
    document.head.innerHTML = '<meta name="csrf-token" content="from-meta">'
    await api.post('/x')
    expect(requests[0].headers.get('X-XSRF-TOKEN')).toBe('from-meta')
  })

  it('is not sent on GET, and can be disabled', async () => {
    cookieCsrf()
    await api.get('/x')
    config.csrf = null
    await api.post('/x')
    expect(requests.map((r) => r.headers.get('X-XSRF-TOKEN'))).toEqual([null, null])
  })

})

describe('cross-origin safety', () => {
  beforeEach(() => {
    config.csrf = { cookie: 'XSRF-TOKEN', header: 'X-XSRF-TOKEN' }
    document.cookie = 'XSRF-TOKEN=secret; path=/'
  })

  it('api never sends the CSRF token to another origin', async () => {
    await api.post('https://evil.example/steal', {})
    await api.post('//evil.example/steal', {})
    await api.post(`${location.origin}/ok`, {})
    await api.post('/ok', {})
    expect(requests.map((r) => r.headers.get('X-XSRF-TOKEN'))).toEqual([null, null, 'secret', 'secret'])
  })

  it('declarative state-changing requests to another origin are refused', async () => {
    const onError = vi.fn()
    document.addEventListener('mini:error', onError)
    document.body.innerHTML = `
      <button data-post="https://evil.example/x">a</button>
      <form action="//evil.example/y" method="post" data-fetch></form>`
    await tick()
    document.querySelector('button')!.click()
    submit(document.querySelector('form')!)
    await settle()
    expect(requests.length).toBe(0)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(String(onError.mock.calls[0][0].detail.error)).toMatch(/cross-origin/)
    document.removeEventListener('mini:error', onError)
  })

  it('declarative cross-origin GET is allowed but carries no CSRF token', async () => {
    document.body.innerHTML = `<button data-get="https://cdn.example/snippet">a</button>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(requests.length).toBe(1)
    expect(requests[0].headers.get('X-XSRF-TOKEN')).toBeNull()
  })
})

describe('redirects', () => {
  it('an HTTP redirect navigates the window instead of swapping the login page', async () => {
    const assigned = stubLocation()
    handler = () => redirected('/login', htmlRes('<form>login page</form>'))
    document.body.innerHTML = `<button data-get="/items" data-target="#t">b</button><table id="t"><tr><td>rows</td></tr></table>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(assigned).toEqual([`${location.origin}/login`])
    expect(document.getElementById('t')!.textContent).toBe('rows')
  })

  it('cancelling mini:redirect swaps the redirected response instead', async () => {
    const assigned = stubLocation()
    handler = () => redirected('/items/', htmlRes('<b>list</b>'))
    document.body.innerHTML = `<div id="t" data-get="/items"></div>`
    document.getElementById('t')!.addEventListener('mini:redirect', (e) => e.preventDefault())
    await trigger(document.getElementById('t')!)
    expect(assigned).toEqual([])
    expect(document.getElementById('t')!.innerHTML).toBe('<b>list</b>')
  })

  it('api: redirect to an HTML page navigates and throws; redirected JSON is returned', async () => {
    const assigned = stubLocation()
    handler = () => redirected('/login', htmlRes('<html>login</html>'))
    const err = (await api.get('/users').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toMatch(/Redirected/)
    expect(assigned).toEqual([`${location.origin}/login`])

    handler = () => redirected('/users/', jsonRes([1]))
    expect(await api.get('/users')).toEqual([1])
  })
})

describe('data-swap-error', () => {
  it('swaps validation-error HTML for listed statuses and reports it as an error', async () => {
    handler = () => htmlRes('<form id="item-form"><p class="error">Name is required</p></form>', { status: 422 })
    document.body.innerHTML = `
      <div id="modal"><form id="item-form" data-post="/items" data-target="#item-form" data-swap="outerHTML" data-swap-error="422"></form></div>`
    await tick()
    const after = vi.fn()
    const error = vi.fn()
    document.addEventListener('mini:after', after)
    document.addEventListener('mini:error', error)
    submit(document.querySelector('form')!)
    await settle()
    expect(document.querySelector('#modal .error')!.textContent).toBe('Name is required')
    expect(after).not.toHaveBeenCalled()
    expect(error.mock.calls[0][0].detail).toMatchObject({ swapped: true })
    document.removeEventListener('mini:after', after)
    document.removeEventListener('mini:error', error)
  })

  it('does not swap statuses that are not listed; supports 4xx patterns', async () => {
    let status = 500
    handler = () => htmlRes('<b>error page</b>', { status })
    document.body.innerHTML = `
      <div id="a" data-post="/x" data-swap-error="422, 409">keep</div>
      <div id="b" data-post="/x" data-swap-error="4xx">keep</div>`
    await trigger(document.getElementById('a')!)
    status = 409
    await trigger(document.getElementById('b')!)
    expect(document.getElementById('a')!.textContent).toBe('keep')
    expect(document.getElementById('b')!.textContent).toBe('error page')
  })
})

describe('data-fetch', () => {
  it('uses a form\'s native action and method', async () => {
    document.body.innerHTML = `
      <form action="/items/42" method="post" data-fetch data-target="#out"><input name="name" value="Acme"></form>
      <div id="out"></div>`
    await tick()
    const ev = submit(document.querySelector('form')!)
    await settle()
    expect(ev.defaultPrevented).toBe(true)
    expect(requests[0].method).toBe('POST')
    expect(new URL(requests[0].url).pathname).toBe('/items/42')
    expect(await requests[0].text()).toBe('name=Acme')
  })

  it('GET forms (no method) put fields in the query string', async () => {
    document.body.innerHTML = `<form action="/search" data-fetch><input name="q" value="acme"></form>`
    await tick()
    submit(document.querySelector('form')!)
    await settle()
    expect(requests[0].method).toBe('GET')
    expect(new URL(requests[0].url).search).toBe('?q=acme')
  })

  it('respects the submit button\'s formaction and formmethod', async () => {
    document.body.innerHTML = `
      <form action="/items/42" method="post" data-fetch>
        <button name="op" value="save">Save</button>
        <button formaction="/items/42/preview" formmethod="get" name="op" value="preview">Preview</button>
      </form>`
    await tick()
    const [save, preview] = document.querySelectorAll('button')
    submit(document.querySelector('form')!, save)
    await settle()
    submit(document.querySelector('form')!, preview)
    await settle()
    expect([requests[0].method, new URL(requests[0].url).pathname]).toEqual(['POST', '/items/42'])
    expect(await requests[0].text()).toBe('op=save')
    expect([requests[1].method, new URL(requests[1].url).pathname]).toEqual(['GET', '/items/42/preview'])
  })

  it('leaves method="dialog" forms and formmethod="dialog" buttons to the browser', async () => {
    document.body.innerHTML = `
      <form id="a" method="dialog" data-fetch></form>
      <form id="b" action="/x" method="post" data-fetch><button formmethod="dialog">Close</button></form>`
    await tick()
    const a = submit(document.getElementById('a') as HTMLFormElement)
    const b = submit(document.getElementById('b') as HTMLFormElement, document.querySelector('button')!)
    await settle()
    expect([a.defaultPrevented, b.defaultPrevented]).toEqual([false, false])
    expect(requests.length).toBe(0)
  })

  it('links use href; modifier clicks and target=_blank stay native', async () => {
    handler = () => htmlRes('<p>item</p>')
    document.body.innerHTML = `
      <a id="a" href="/items/42" data-fetch data-target="#out">Item</a>
      <a id="b" href="/items/43" target="_blank" data-fetch>New tab</a>
      <div id="out"></div>`
    await tick()
    // Runs after mini's document listener: record its decision, then stop happy-dom navigating.
    const native: boolean[] = []
    const record = (e: Event) => {
      native.push(!e.defaultPrevented)
      e.preventDefault()
    }
    window.addEventListener('click', record)
    document.getElementById('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
    document.getElementById('b')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    window.removeEventListener('click', record)
    await settle()
    expect([...native, requests.length]).toEqual([true, true, 0])

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true })
    document.getElementById('a')!.dispatchEvent(plain)
    await settle()
    expect(plain.defaultPrevented).toBe(true)
    expect(new URL(requests[0].url).pathname).toBe('/items/42')
    expect(document.getElementById('out')!.innerHTML).toBe('<p>item</p>')
  })
})

describe('request bodies', () => {
  it('DELETE sends form data in the body, never the URL', async () => {
    document.body.innerHTML = `
      <form>
        <input type="hidden" name="token" value="secret-hidden">
        <input name="note" value="typed by user">
        <button type="button" data-delete="/items/42" data-vals='{"reason":"cleanup"}'>Delete</button>
      </form>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    const req = requests[0]
    expect(req.method).toBe('DELETE')
    expect(new URL(req.url).pathname + new URL(req.url).search).toBe('/items/42')
    const body = new URLSearchParams(await req.text())
    expect(body.get('token')).toBe('secret-hidden')
    expect(body.get('note')).toBe('typed by user')
    expect(body.get('reason')).toBe('cleanup')
  })

  it('only GET uses the query string', async () => {
    document.body.innerHTML = `
      <button id="g" data-get="/a" data-vals='{"x":1}'></button>
      <button id="p" data-put="/b" data-vals='{"x":1}'></button>`
    await tick()
    document.getElementById('g')!.click()
    document.getElementById('p')!.click()
    await settle()
    const [get, put] = requests
    expect(new URL(get.url).search).toBe('?x=1')
    expect(new URL(put.url).search).toBe('')
    expect(await put.text()).toBe('x=1')
  })

  it('multipart: enctype is case-insensitive and formenctype overrides it', async () => {
    document.body.innerHTML = `
      <form id="upper" action="/u" method="post" enctype="MULTIPART/FORM-DATA" data-fetch><input name="a" value="1"></form>
      <form id="plain" action="/p" method="post" data-fetch>
        <input name="a" value="1">
        <button formenctype="multipart/form-data">Upload</button>
      </form>
      <form id="clobbered" action="/c" method="post" enctype="multipart/form-data" data-fetch><input name="enctype" value="x"></form>`
    await tick()
    submit(document.getElementById('upper') as HTMLFormElement)
    const plain = document.getElementById('plain') as HTMLFormElement
    submit(plain, plain.querySelector('button')!)
    submit(document.getElementById('clobbered') as HTMLFormElement)
    await settle()
    for (const req of requests) expect(req.headers.get('Content-Type')).toMatch(/^multipart\/form-data/)
    expect(requests.length).toBe(3)
  })

  it('a file input outside any form uploads its files as multipart', async () => {
    document.body.innerHTML = '<input type="file" name="doc" multiple data-post="/upload" data-swap="none">'
    await tick()
    const input = document.querySelector('input')!
    const dt = new DataTransfer()
    dt.items.add(new File(['hello'], 'a.txt'))
    dt.items.add(new File(['bye'], 'b.txt'))
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    const req = requests[0]
    expect(req.headers.get('Content-Type')).toMatch(/^multipart\/form-data/)
    const files = (await req.formData()).getAll('doc') as File[]
    expect(files.map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    expect(await files[0].text()).toBe('hello')
  })

  it('a file field in a urlencoded form sends its file name, like a native submit', async () => {
    document.body.innerHTML = `
      <form action="/f" method="post" data-fetch data-swap="none">
        <input type="file" name="doc"><input name="title" value="Report">
      </form>`
    await tick()
    const dt = new DataTransfer()
    dt.items.add(new File(['hello'], 'a.txt'))
    document.querySelector<HTMLInputElement>('input[type=file]')!.files = dt.files
    submit(document.querySelector('form')!)
    await settle()
    expect(requests[0].headers.get('Content-Type')).toMatch(/^application\/x-www-form-urlencoded/)
    expect(await requests[0].text()).toBe('doc=a.txt&title=Report')
  })
})

describe('native navigation stays native', () => {
  /** Record whether mini left the event alone, then stop happy-dom from navigating. */
  function nativeOutcome(dispatch: () => void): boolean[] {
    const native: boolean[] = []
    const record = (e: Event) => {
      native.push(!e.defaultPrevented)
      e.preventDefault()
    }
    window.addEventListener('click', record)
    window.addEventListener('submit', record)
    dispatch()
    window.removeEventListener('click', record)
    window.removeEventListener('submit', record)
    return native
  }

  it('<a download> and target="_blank" links are not intercepted', async () => {
    document.body.innerHTML = `
      <a id="d" href="/report.csv" download data-fetch>CSV</a>
      <a id="t" href="/items/1" target="_BLANK" data-get="/items/1">New tab</a>`
    await tick()
    const native = nativeOutcome(() => {
      for (const id of ['d', 't']) document.getElementById(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await settle()
    expect(native).toEqual([true, true])
    expect(requests.length).toBe(0)
  })

  it('forms with target="_blank" or a formtarget="_blank" button are not intercepted', async () => {
    document.body.innerHTML = `
      <form id="f" action="/print" method="post" target="_blank" data-fetch></form>
      <form id="g" action="/items" method="post" data-fetch>
        <button id="save">Save</button><button id="print" formtarget="_blank">Print</button>
        <button id="here" formtarget="_self">Here</button>
      </form>`
    await tick()
    const g = document.getElementById('g') as HTMLFormElement
    const native = nativeOutcome(() => {
      submit(document.getElementById('f') as HTMLFormElement)
      submit(g, document.getElementById('print')!)
      submit(g, document.getElementById('here')!)
    })
    await settle()
    expect(native).toEqual([true, true, false])
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/items'])
  })
})

describe('reads vs writes (in-flight policy)', () => {
  /** A fetch handler that waits until the test releases each request. */
  function gated() {
    const gates: ((r: Response) => void)[] = []
    handler = () => new Promise((resolve) => gates.push(resolve))
    return (i: number, res: Response) => gates[i](res)
  }

  it('a double-submitted write sends one request; the second submit is still kept from the browser', async () => {
    const release = gated()
    document.body.innerHTML = `<form action="/items" method="post" data-fetch data-target="#out" data-confirm="Save?"><input name="a" value="1"></form><div id="out"></div>`
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    await tick()
    const form = document.querySelector('form')!
    const first = submit(form)
    const second = submit(form)
    await tick()
    expect([first.defaultPrevented, second.defaultPrevented]).toEqual([true, true])
    expect(requests.length).toBe(1)
    expect(confirmSpy).toHaveBeenCalledOnce() // not asked again for the ignored duplicate
    release(0, htmlRes('saved'))
    await settle()
    expect(document.getElementById('out')!.textContent).toBe('saved')
    submit(form) // once finished, a new submit goes through
    await settle()
    expect(requests.length).toBe(2)
  })

  it('trigger() during a pending write returns the pending request', async () => {
    const release = gated()
    document.body.innerHTML = `<div id="t" data-post="/x"></div>`
    const el = document.getElementById('t')!
    const p1 = trigger(el)
    let secondDone = false
    const p2 = trigger(el).then(() => (secondDone = true))
    await tick()
    expect(secondDone).toBe(false)
    release(0, htmlRes('done'))
    await Promise.all([p1, p2])
    expect(requests.length).toBe(1)
    expect(el.textContent).toBe('done')
  })

  it('a pending read is replaced by a newer request (Preview, then Save)', async () => {
    const release = gated()
    document.body.innerHTML = `
      <form action="/items" method="post" data-fetch data-target="#out">
        <button id="save">Save</button><button id="preview" formaction="/items/preview" formmethod="get">Preview</button>
      </form><div id="out"></div>`
    await tick()
    const form = document.querySelector('form')!
    submit(form, document.getElementById('preview')!)
    submit(form, document.getElementById('save')!)
    await tick()
    expect(requests.map((r) => r.method)).toEqual(['GET', 'POST'])
    expect(requests[0].signal.aborted).toBe(true)
    release(1, htmlRes('saved'))
    release(0, htmlRes('preview'))
    await settle()
    expect(document.getElementById('out')!.textContent).toBe('saved')
  })

  it('removing the source mid-write does not abort it; completion fires on document with source', async () => {
    const release = gated()
    document.body.innerHTML = `<div id="modal"><button id="save" data-post="/items" data-target="#list">Save</button></div><ul id="list"></ul>`
    await tick()
    const button = document.getElementById('save')!
    const after = vi.fn()
    document.addEventListener('mini:after', after)
    button.click()
    await tick()
    document.getElementById('modal')!.remove() // e.g. the dialog closed
    await tick()
    expect(requests[0].signal.aborted).toBe(false)
    release(0, htmlRes('<li>new item</li>'))
    await settle()
    expect(document.getElementById('list')!.innerHTML).toBe('<li>new item</li>')
    expect(after.mock.calls[0][0].target).toBe(document)
    expect(after.mock.calls[0][0].detail).toMatchObject({ source: button, swapped: true })
    document.removeEventListener('mini:after', after)
  })

  it('a finished write whose target is gone is not swapped (swapped: false)', async () => {
    const release = gated()
    document.body.innerHTML = `<div id="modal"><form data-post="/items" data-target="#modal-body"><div id="modal-body">form</div></form></div>`
    await tick()
    const after = vi.fn()
    document.addEventListener('mini:after', after)
    submit(document.querySelector('form')!)
    await tick()
    const body = document.getElementById('modal-body')!
    document.getElementById('modal')!.remove()
    release(0, htmlRes('<p>saved</p>'))
    await settle()
    expect(body.textContent).toBe('form')
    expect(after.mock.calls[0][0].detail).toMatchObject({ swapped: false })
    document.removeEventListener('mini:after', after)
  })

  it('removing the source mid-read aborts it', async () => {
    gated()
    document.body.innerHTML = `<section><button data-get="/panel" data-target="#out">Load</button></section><div id="out">old</div>`
    await tick()
    document.querySelector('button')!.click()
    await tick()
    document.querySelector('section')!.remove()
    await tick()
    expect(requests[0].signal.aborted).toBe(true)
    expect(document.getElementById('out')!.textContent).toBe('old')
  })

  it('aria-busy stays on a shared target until every request into it has finished', async () => {
    const release = gated()
    document.body.innerHTML = `
      <button id="a" data-get="/a" data-target="#out"></button>
      <button id="b" data-get="/b" data-target="#out"></button><div id="out"></div>`
    await tick()
    document.getElementById('a')!.click()
    document.getElementById('b')!.click()
    await tick()
    const out = document.getElementById('out')!
    expect(out.getAttribute('aria-busy')).toBe('true')
    release(0, htmlRes('a'))
    await settle()
    expect(out.getAttribute('aria-busy')).toBe('true') // b is still loading
    release(1, htmlRes('b'))
    await settle()
    expect(out.hasAttribute('aria-busy')).toBe(false)
  })

  it('every event detail carries the source element', async () => {
    handler = () => htmlRes('ok')
    document.body.innerHTML = `<div id="t" data-get="/x"></div>`
    const el = document.getElementById('t')!
    const sources: unknown[] = []
    for (const type of ['mini:before', 'mini:after']) el.addEventListener(type, (e) => sources.push((e as CustomEvent).detail.source))
    await trigger(el)
    expect(sources).toEqual([el, el])
  })
})

describe('swapped flag', () => {
  const detailOf = (type: string) =>
    new Promise<any>((resolve) => document.addEventListener(type, (e) => resolve((e as CustomEvent).detail), { once: true }))

  it('data-swap="none" reports swapped: false on success and leaves the target alone', async () => {
    handler = () => htmlRes('<b>reply</b>')
    document.body.innerHTML = `<div id="t" data-post="/x" data-swap="none">keep</div>`
    const after = detailOf('mini:after')
    await trigger(document.getElementById('t')!)
    expect((await after).swapped).toBe(false)
    expect(document.getElementById('t')!.textContent).toBe('keep')
  })

  it('data-swap="none" with a listed error status reports swapped: false', async () => {
    handler = () => htmlRes('<p class="error">invalid</p>', { status: 422 })
    document.body.innerHTML = `<div id="t" data-post="/x" data-swap="none" data-swap-error="422">keep</div>`
    const error = detailOf('mini:error')
    await trigger(document.getElementById('t')!)
    expect(await error).toMatchObject({ swapped: false })
    expect(document.getElementById('t')!.textContent).toBe('keep')
  })

  it('data-swap="delete" changes the page, so it reports swapped: true', async () => {
    handler = () => htmlRes('')
    document.body.innerHTML = `<ul><li id="t" data-delete="/items/1" data-swap="delete">row</li></ul>`
    const after = detailOf('mini:after')
    await trigger(document.getElementById('t')!)
    expect((await after).swapped).toBe(true)
    expect(document.getElementById('t')).toBeNull()
  })

  it('swap() returns whether the page changed', () => {
    document.body.innerHTML = `<div id="t">keep</div>`
    expect(swap('#t', '<i>x</i>', 'none')).toBe(false)
    expect(document.getElementById('t')!.textContent).toBe('keep')
    expect(swap('#t', '<i>x</i>')).toBe(true)
  })
})

describe('URL handling', () => {
  afterEach(() => document.head.querySelector('base')?.remove())

  it('a <base href> on another origin: relative writes are refused, api sends no CSRF token', async () => {
    document.head.innerHTML = '<meta name="csrf-token" content="secret"><base href="https://evil.example/">'
    const onError = vi.fn()
    document.addEventListener('mini:error', onError)
    document.body.innerHTML = `<button data-post="/steal">b</button>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(requests.length).toBe(0)
    expect(String(onError.mock.calls[0][0].detail.error)).toMatch(/cross-origin/)
    document.removeEventListener('mini:error', onError)

    await api.post('/steal', {})
    expect(new URL(requests[0].url).origin).toBe('https://evil.example')
    expect(requests[0].headers.get('X-CSRF-Token')).toBeNull()
  })

  it('a same-origin <base href> still gets the token (fetch and the check use the same URL)', async () => {
    document.head.innerHTML = `<meta name="csrf-token" content="secret"><base href="${location.origin}/app/">`
    document.body.innerHTML = `<button data-post="items">b</button>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    expect(new URL(requests[0].url).pathname).toBe('/app/items')
    expect(requests[0].headers.get('X-CSRF-Token')).toBe('secret')
  })


  it('data-fetch GET forms replace the action query, like a native submit', async () => {
    document.body.innerHTML = `<form action="/search?q=old&stale=1" data-fetch><input name="q" value="new"></form>`
    await tick()
    submit(document.querySelector('form')!)
    await settle()
    expect(new URL(requests[0].url).search).toBe('?q=new')
  })

  it('declarative GET fields go before the URL fragment', async () => {
    document.body.innerHTML = '<form data-get="/search#results"><input name="q" value="new"></form>'
    await trigger(document.querySelector('form')!)
    expect(new URL(requests[0].url).searchParams.get('q')).toBe('new')
  })

  it('api query options go before the URL fragment', async () => {
    await api.get('/search#results', { query: { q: 'new' } })
    expect(new URL(requests[0].url).searchParams.get('q')).toBe('new')
  })

  it('explicit data-get keeps its own query and adds the fields', async () => {
    document.body.innerHTML = `<form data-get="/search?scope=all"><input name="q" value="new"></form>`
    await tick()
    submit(document.querySelector('form')!)
    await settle()
    expect(new URL(requests[0].url).search).toBe('?scope=all&q=new')
  })
})

describe('polling (data-trigger="every …")', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** Make document.hidden report the given value and fire visibilitychange. */
  function setHidden(hidden: boolean) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  afterEach(() => {
    delete (document as { hidden?: boolean }).hidden
  })

  it('requests on each interval, starting one interval after mount', async () => {
    let n = 0
    handler = () => htmlRes(`v${++n}`)
    document.body.innerHTML = `<div data-get="/status" data-trigger="every 5s"></div>`
    await vi.advanceTimersByTimeAsync(4999)
    expect(requests.length).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(requests.length).toBe(1)
    expect(document.querySelector('div')!.textContent).toBe('v1')
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.length).toBe(2)
    expect(document.querySelector('div')!.textContent).toBe('v2')
  })

  it('combines with load, and accepts ms and m units', async () => {
    document.body.innerHTML = `
      <div id="a" data-get="/a" data-trigger="load, every 200ms"></div>
      <div id="b" data-get="/b" data-trigger="every 1m"></div>`
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/a'])
    await vi.advanceTimersByTimeAsync(200)
    expect(requests.length).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000 - 200)
    expect(requests.filter((r) => new URL(r.url).pathname === '/b').length).toBe(1)
  })

  it('waits for the previous request to finish before counting the next interval', async () => {
    const gates: ((r: Response) => void)[] = []
    handler = () => new Promise((resolve) => gates.push(resolve))
    document.body.innerHTML = `<div data-get="/status" data-trigger="every 1s"></div>`
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(1)
    await vi.advanceTimersByTimeAsync(5000) // slow server: no pile-up, nothing aborted
    expect(requests.length).toBe(1)
    expect(requests[0].signal.aborted).toBe(false)
    gates[0](htmlRes('done'))
    await vi.advanceTimersByTimeAsync(999)
    expect(requests.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requests.length).toBe(2)
  })

  it('does not interrupt a request already running for the element', async () => {
    const gates: ((r: Response) => void)[] = []
    handler = () => new Promise((resolve) => gates.push(resolve))
    document.body.innerHTML = `<button data-get="/status" data-trigger="click, every 1s"></button>`
    await vi.advanceTimersByTimeAsync(500)
    document.querySelector('button')!.click()
    await vi.advanceTimersByTimeAsync(2000)
    expect(requests.length).toBe(1)
    expect(requests[0].signal.aborted).toBe(false)
    gates[0](htmlRes('x'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(2)
  })

  it('keeps polling after an error', async () => {
    handler = () => htmlRes('nope', { status: 500 })
    const errors = vi.fn()
    document.addEventListener('mini:error', errors)
    try {
      document.body.innerHTML = `<div data-get="/status" data-trigger="every 1s"></div>`
      await vi.advanceTimersByTimeAsync(3000)
      expect(requests.length).toBe(3)
      expect(errors).toHaveBeenCalledTimes(3)
    } finally {
      document.removeEventListener('mini:error', errors)
    }
  })

  it('stops when the element is removed, and when stop() is called', async () => {
    document.body.innerHTML = `<div id="a" data-get="/a" data-trigger="every 1s"></div><div id="b" data-get="/b" data-trigger="every 1s"></div>`
    await vi.advanceTimersByTimeAsync(0)
    document.getElementById('a')!.remove()
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/b'])
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.length).toBe(1)
    stop = start() // restarting resumes polling
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(2)
  })

  it('stops when an outerHTML reply drops "every", and continues when it keeps it', async () => {
    let done = false
    handler = () =>
      htmlRes(
        done
          ? `<div id="s" data-get="/status" data-swap="outerHTML" data-target="this">ready</div>`
          : `<div id="s" data-get="/status" data-swap="outerHTML" data-target="this" data-trigger="every 1s">pending</div>`,
      )
    document.body.innerHTML = `<div id="s" data-get="/status" data-swap="outerHTML" data-target="this" data-trigger="every 1s"></div>`
    await vi.advanceTimersByTimeAsync(1000)
    expect(document.getElementById('s')!.textContent).toBe('pending')
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(2)
    done = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(document.getElementById('s')!.textContent).toBe('ready')
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.length).toBe(3)
  })

  it('stops when "every" is removed from data-trigger, and does not double up on re-mount', async () => {
    document.body.innerHTML = `<div data-get="/status" data-trigger="every 1s"></div>`
    await vi.advanceTimersByTimeAsync(0)
    const div = document.querySelector('div')!
    div.setAttribute('data-target', 'this') // unrelated attribute change
    div.setAttribute('data-trigger', 'every 1s') // re-mounts the element
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(1)
    div.setAttribute('data-trigger', 'click')
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.length).toBe(1)
  })

  it('restarts with the new interval when data-trigger changes', async () => {
    document.body.innerHTML = `<div id="a" data-get="/a" data-trigger="every 60s"></div><div id="b" data-get="/b" data-trigger="every 60s"></div>`
    await vi.advanceTimersByTimeAsync(0)
    const a = document.getElementById('a')!
    a.setAttribute('data-trigger', 'click') // off…
    await vi.advanceTimersByTimeAsync(0)
    a.setAttribute('data-trigger', 'every 1s') // …and on again: a fresh 1s interval, not the old 60s timer
    document.getElementById('b')!.setAttribute('data-trigger', 'every 1s') // changed directly
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.map((r) => new URL(r.url).pathname).sort()).toEqual(['/a', '/b'])
  })

  it('stops when moved out of the start() scope', async () => {
    stop()
    document.body.innerHTML = `<div id="app"><div id="p" data-get="/status" data-trigger="every 1s"></div></div>`
    stop = start(document.getElementById('app')!)
    await vi.advanceTimersByTimeAsync(0)
    document.body.append(document.getElementById('p')!) // still connected, but outside the scope
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.length).toBe(0)
  })

  it('pauses while the page is hidden and polls once when it is shown again', async () => {
    document.body.innerHTML = `<div data-get="/status" data-trigger="every 1s"></div>`
    await vi.advanceTimersByTimeAsync(0)
    setHidden(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requests.length).toBe(0)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.length).toBe(2)
  })

  it('refuses to poll writes and invalid intervals, with a console error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      document.body.innerHTML = `
        <button data-post="/save" data-trigger="every 1s"></button>
        <form action="/save" method="post" data-fetch data-trigger="every 1s"></form>
        <div data-get="/a" data-trigger="every 5"></div>
        <div data-get="/b" data-trigger="every soon"></div>
        <div data-get="/c" data-trigger="every 36000m"></div>`
      await vi.advanceTimersByTimeAsync(10_000)
      expect(requests.length).toBe(0)
      const messages = error.mock.calls.map((c) => String(c[0]))
      expect(messages.filter((m) => m.includes('GET')).length).toBe(2)
      expect(messages.filter((m) => m.includes('interval')).length).toBe(3) // 36000m overflows setTimeout
      expect(messages.every((m) => m.startsWith('mini:'))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })
})

describe('out-of-band swaps (data-swap-oob)', () => {
  const detailOf = (type: string) =>
    new Promise<any>((resolve) => document.addEventListener(type, (e) => resolve((e as CustomEvent).detail), { once: true }))
  const page = `
    <button data-post="/send" data-target="#status">Send</button>
    <section id="status">draft</section>
    <aside><ul id="checklist"><li>old</li></ul></aside>`

  it('one reply updates the target and every element marked by id', async () => {
    handler = () =>
      htmlRes(`<p>sent</p>
        <ul id="checklist" data-swap-oob class="new"><li>invoice sent</li></ul>`)
    document.body.innerHTML = page
    const after = detailOf('mini:after')
    await trigger(document.querySelector('button')!)
    expect(document.getElementById('status')!.innerHTML.trim()).toBe('<p>sent</p>')
    const list = document.getElementById('checklist')!
    expect(list.className).toBe('new')
    expect(list.textContent).toBe('invoice sent')
    expect(list.hasAttribute('data-swap-oob')).toBe(false)
    expect(document.querySelectorAll('#checklist').length).toBe(1)
    expect((await after).swapped).toBe(true)
  })

  it('a swap mode as value inserts the element’s children that way', () => {
    document.body.innerHTML = `<div id="main"></div><ul id="rows"><li>1</li></ul><span id="count">1</span>`
    swap(
      '#main',
      `<p>main</p>
       <ul id="rows" data-swap-oob="beforeend"><li>2</li></ul>
       <span id="count" data-swap-oob="innerHTML">2</span>`,
    )
    expect(document.getElementById('rows')!.innerHTML).toBe('<li>1</li><li>2</li>')
    expect(document.getElementById('count')!.outerHTML).toBe('<span id="count">2</span>')
    expect(document.getElementById('main')!.innerHTML.trim()).toBe('<p>main</p>')
  })

  it('works with data-swap="none": only the out-of-band parts change', async () => {
    handler = () => htmlRes(`<p>ignored</p><ul id="checklist" data-swap-oob><li>done</li></ul>`)
    document.body.innerHTML = page.replace('data-target="#status"', 'data-target="#status" data-swap="none"')
    const after = detailOf('mini:after')
    await trigger(document.querySelector('button')!)
    expect(document.getElementById('status')!.textContent).toBe('draft')
    expect(document.getElementById('checklist')!.textContent).toBe('done')
    expect((await after).swapped).toBe(true)
  })

  it('data-select applies to the rest of the reply', async () => {
    handler = () => htmlRes(`<ul id="checklist" data-swap-oob><li>done</li></ul><div><p class="pick">picked</p><p>not</p></div>`)
    document.body.innerHTML = page.replace('data-target="#status"', 'data-target="#status" data-select=".pick, ul"')
    await trigger(document.querySelector('button')!)
    expect(document.getElementById('status')!.innerHTML).toBe('<p class="pick">picked</p>')
    expect(document.getElementById('checklist')!.textContent).toBe('done')
  })

  it('only top-level elements are out-of-band', () => {
    document.body.innerHTML = `<div id="main"></div><p id="x">x</p>`
    swap('#main', `<div><p id="x" data-swap-oob>nested</p></div>`)
    expect(document.getElementById('main')!.textContent).toBe('nested')
    expect(document.querySelectorAll('#x').length).toBe(2) // left in place, inside the main content
  })

  it('a missing id is a console error; the rest still applies', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      handler = () =>
        htmlRes(`<p>sent</p><div id="nope" data-swap-oob>?</div><div data-swap-oob>no id</div>
          <ul id="checklist" data-swap-oob><li>done</li></ul>`)
      document.body.innerHTML = page
      await trigger(document.querySelector('button')!)
      expect(document.getElementById('status')!.textContent!.trim()).toBe('sent')
      expect(document.getElementById('checklist')!.textContent).toBe('done')
      expect(document.body.textContent).not.toContain('no id')
      expect(error).toHaveBeenCalledTimes(2)
      expect(String(error.mock.calls[0][0])).toMatch(/^mini: .*nope/)
    } finally {
      error.mockRestore()
    }
  })

  it('"none" skips a part; an unknown mode is a console error; neither stops the rest', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      handler = () =>
        htmlRes(`<p>sent</p>
          <section id="status" data-swap-oob="none">skipped</section>
          <ul id="checklist" data-swap-oob="beforend"><li>typo</li></ul>
          <aside id="side" data-swap-oob>new side</aside>`)
      document.body.innerHTML = page + `<aside id="side">old side</aside>`
      const after = detailOf('mini:after')
      const failed = vi.fn()
      document.addEventListener('mini:error', failed, { once: true })
      await trigger(document.querySelector('button')!)
      expect(document.getElementById('status')!.textContent!.trim()).toBe('sent')
      expect(document.getElementById('checklist')!.textContent).toBe('old')
      expect(document.getElementById('side')!.textContent).toBe('new side')
      expect(failed).not.toHaveBeenCalled()
      expect((await after).swapped).toBe(true)
      expect(error).toHaveBeenCalledOnce()
      expect(String(error.mock.calls[0][0])).toMatch(/^mini: .*beforend/)
      // A reply whose only out-of-band part is "none" changes nothing.
      document.body.innerHTML = `<div id="t">keep</div>`
      expect(swap('#t', '<div id="t" data-swap-oob="none">x</div>', 'none')).toBe(false)
      expect(document.getElementById('t')!.textContent).toBe('keep')
    } finally {
      error.mockRestore()
    }
  })

  it('applies with a listed error status, not with an unlisted one', async () => {
    handler = () => htmlRes(`<p>invalid</p><ul id="checklist" data-swap-oob><li>flagged</li></ul>`, { status: 422 })
    document.body.innerHTML = page.replace('data-target="#status"', 'data-target="#status" data-swap-error="422"')
    await trigger(document.querySelector('button')!)
    expect(document.getElementById('checklist')!.textContent).toBe('flagged')

    document.body.innerHTML = page
    await trigger(document.querySelector('button')!)
    expect(document.getElementById('checklist')!.textContent).toBe('old')
  })

  it('applies when a write finishes after its target left the page', async () => {
    const gates: ((r: Response) => void)[] = []
    handler = () => new Promise((resolve) => gates.push(resolve))
    document.body.innerHTML = page
    const done = trigger(document.querySelector('button')!)
    await tick()
    document.getElementById('status')!.remove()
    const after = detailOf('mini:after')
    gates[0](htmlRes(`<p>sent</p><ul id="checklist" data-swap-oob><li>done</li></ul>`))
    await done
    expect(document.getElementById('checklist')!.textContent).toBe('done')
    expect((await after).swapped).toBe(true)
  })

  it('activates behaviors and fetch attributes in out-of-band content', async () => {
    const setup = vi.fn()
    behavior('oob-widget', setup)
    document.body.innerHTML = `<div id="main"></div><div id="w"></div>`
    swap('#main', `<div id="w" data-swap-oob><span data-behavior="oob-widget"></span><i data-get="/more" data-trigger="load"></i></div>`)
    await settle()
    expect(document.getElementById('main')!.innerHTML).toBe('')
    expect(document.querySelectorAll('#w').length).toBe(1)
    expect(setup).toHaveBeenCalledOnce()
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/more'])
  })

  it('runs after the main swap, so it updates what the main swap inserted', () => {
    document.body.innerHTML = `<div id="wrap"></div>`
    swap('#wrap', `<p id="inner">from main</p><p id="inner" data-swap-oob>from oob</p>`)
    expect(document.getElementById('inner')!.textContent).toBe('from oob')
    expect(document.querySelectorAll('#inner').length).toBe(1)
  })
})

describe('custom confirm dialogs (config.confirm)', () => {
  /** A config.confirm whose answers the test gives later, like a dialog waiting for a click. */
  function dialog() {
    const asked: { message: string; el: Element; answer: (ok: boolean) => void }[] = []
    config.confirm = (message, el) => new Promise<boolean>((answer) => asked.push({ message, el, answer }))
    return asked
  }

  it('waits for the answer: yes sends, no does not', async () => {
    const asked = dialog()
    document.body.innerHTML = `<button data-delete="/items/1" data-confirm="Delete item?" data-target="#out">x</button><div id="out"></div>`
    await tick()
    const button = document.querySelector('button')!
    const before = vi.fn()
    button.addEventListener('mini:before', before)

    button.click()
    await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0].message).toBe('Delete item?')
    expect(asked[0].el).toBe(button)
    expect(requests.length).toBe(0)
    asked[0].answer(false)
    await settle()
    expect(requests.length).toBe(0)
    expect(before).not.toHaveBeenCalled()

    button.click()
    await settle()
    asked[1].answer(true)
    await settle()
    expect(requests.map((r) => r.method)).toEqual(['DELETE'])
    expect(document.getElementById('out')!.textContent).toBe('ok')
  })

  it('a plain boolean answer works too, and the default is the browser confirm()', async () => {
    document.body.innerHTML = `<button data-get="/a" data-confirm="Sure?">a</button>`
    await tick()
    const native = vi.fn(() => true)
    vi.stubGlobal('confirm', native)
    document.querySelector('button')!.click()
    await settle()
    expect(native).toHaveBeenCalledWith('Sure?')
    config.confirm = () => false
    document.querySelector('button')!.click()
    await settle()
    expect(requests.length).toBe(1)
  })

  it('ignores repeat triggers while asking, and keeps them from the browser', async () => {
    const asked = dialog()
    document.body.innerHTML = `
      <form data-post="/save" data-confirm="Save?" data-target="#out">
        <input name="a" value="1"><button name="mode" value="draft">Save draft</button>
      </form><div id="out"></div>`
    await tick()
    const form = document.querySelector('form')!
    const button = form.querySelector('button')!
    const first = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button })
    const second = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button })
    form.dispatchEvent(first)
    form.dispatchEvent(second)
    await settle()
    expect([first.defaultPrevented, second.defaultPrevented]).toEqual([true, true])
    expect(asked).toHaveLength(1)
    asked[0].answer(true)
    await settle()
    expect(requests).toHaveLength(1)
    expect(await requests[0].text()).toBe('a=1&mode=draft') // the clicked button is still sent
  })

  it('await trigger() resolves after the answer and the request', async () => {
    const asked = dialog()
    document.body.innerHTML = `<div id="t" data-get="/x" data-confirm="Load?"></div>`
    const done = trigger(document.getElementById('t')!)
    await tick()
    asked[0].answer(true)
    await done
    expect(document.getElementById('t')!.textContent).toBe('ok')
  })

  it('a failing config.confirm counts as no and is logged; the next trigger asks again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      document.body.innerHTML = `<button data-get="/a" data-confirm="Sure?">a</button>`
      await tick()
      const button = document.querySelector('button')!
      config.confirm = () => Promise.reject(new Error('dialog broke'))
      button.click()
      await settle()
      config.confirm = () => {
        throw new Error('sync throw')
      }
      button.click()
      await settle()
      expect(requests.length).toBe(0)
      expect(error).toHaveBeenCalledTimes(2)
      expect(String(error.mock.calls[0][0])).toMatch(/^mini: /)
      config.confirm = () => true
      button.click()
      await settle()
      expect(requests.length).toBe(1)
    } finally {
      error.mockRestore()
    }
  })

  it('a late answer is dropped after stop(), or after the element was removed and put back', async () => {
    const asked = dialog()
    document.body.innerHTML = `<div id="box"><button data-post="/save" data-confirm="Save?">s</button></div>`
    await tick()
    const button = document.querySelector('button')!
    button.click()
    await settle()
    stop()
    asked[0].answer(true)
    await settle()
    stop = start()
    await tick()

    button.click()
    await settle()
    button.remove()
    await tick() // the observer unmounts it
    document.getElementById('box')!.append(button)
    await tick()
    asked[1].answer(true)
    await settle()
    expect(requests.length).toBe(0)
    button.click() // a fresh question still works
    await settle()
    asked[2].answer(true)
    await settle()
    expect(requests.length).toBe(1)
  })

  it('ignores delayed triggers that arrive while asking', async () => {
    const asked = dialog()
    document.body.innerHTML = `<form data-post="/save" data-confirm="Save?" data-trigger="submit delay:30ms"><input name="a" value="1"></form>`
    await tick()
    const form = document.querySelector('form')!
    const submit = () => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }))
    submit()
    await new Promise((r) => setTimeout(r, 40))
    expect(asked).toHaveLength(1)
    submit() // while the dialog is open
    asked[0].answer(true)
    await settle()
    await new Promise((r) => setTimeout(r, 40))
    expect(asked).toHaveLength(1)
    expect(requests.length).toBe(1)
  })

  it('does not send when the element left the page while asking', async () => {
    const asked = dialog()
    document.body.innerHTML = `<button data-post="/save" data-confirm="Save?">s</button>`
    await tick()
    document.querySelector('button')!.click()
    await settle()
    document.querySelector('button')!.remove()
    asked[0].answer(true)
    await settle()
    expect(requests.length).toBe(0)
  })
})
