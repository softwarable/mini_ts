import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { config, start } from '../mini'
import { echo, events, waitFor } from './helpers'

let stop: () => void
beforeAll(() => {
  stop = start()
})
afterAll(() => stop())
afterEach(() => document.body.replaceChildren())

it('native validation (minlength) blocks the request for real user input', async () => {
  const seen = events('mini:before')
  document.body.innerHTML = `
    <form action="/test-api/echo" method="post" data-fetch data-target="#out">
      <input name="name" minlength="3"><button>Save</button>
    </form><div id="out"></div>`
  await userEvent.type(document.querySelector('input')!, 'ab')
  await userEvent.click(document.querySelector('button')!)
  await new Promise((r) => setTimeout(r, 150))
  expect(seen).toHaveLength(0)
  expect(document.querySelector('input')!.validity.tooShort).toBe(true)
  seen.off()
})

it('pressing Enter submits with the first submit button as submitter', async () => {
  document.body.innerHTML = `
    <form action="/test-api/echo" method="post" data-fetch data-target="#out">
      <input name="name"><button name="op" value="save">Save</button><button name="op" value="draft">Draft</button>
    </form><div id="out"></div>`
  await userEvent.type(document.querySelector('input')!, 'Ada{Enter}')
  await waitFor(() => echo())
  expect(echo()).toMatchObject({ method: 'POST', body: 'name=Ada&op=save', miniRequest: 'true' })
  expect(echo().contentType).toContain('application/x-www-form-urlencoded')
})

it('a clicked button\'s formaction / formmethod / name=value are used', async () => {
  document.body.innerHTML = `
    <form action="/test-api/nowhere" method="post" data-fetch data-target="#out">
      <input name="q" value="acme">
      <button formaction="/test-api/echo" formmethod="get" name="op" value="preview">Preview</button>
    </form><div id="out"></div>`
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => echo())
  expect(echo()).toMatchObject({ method: 'GET', query: { q: 'acme', op: 'preview' }, body: '' })
})

it('uploads files as real multipart/form-data', async () => {
  document.body.innerHTML = `
    <form action="/test-api/echo" method="post" enctype="multipart/form-data" data-fetch data-target="#out">
      <input type="file" name="doc"><input name="title" value="Report"><button>Upload</button>
    </form><div id="out"></div>`
  const dt = new DataTransfer()
  dt.items.add(new File(['hello file'], 'hello.txt', { type: 'text/plain' }))
  document.querySelector<HTMLInputElement>('input[type=file]')!.files = dt.files
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => echo())
  expect(echo().contentType).toMatch(/^multipart\/form-data; boundary=/)
  expect(echo().body).toContain('filename="hello.txt"')
  expect(echo().body).toContain('hello file')
  expect(echo().body).toContain('Report')
})

it('a file input outside any form uploads its file as multipart/form-data', async () => {
  document.body.innerHTML = `<input type="file" name="doc" data-post="/test-api/echo" data-target="#out"><div id="out"></div>`
  const dt = new DataTransfer()
  dt.items.add(new File(['lone file'], 'lone.txt', { type: 'text/plain' }))
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!
  input.files = dt.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await waitFor(() => echo())
  expect(echo().contentType).toMatch(/^multipart\/form-data; boundary=/)
  expect(echo().body).toContain('filename="lone.txt"')
  expect(echo().body).toContain('lone file')
})

it('a file field in a urlencoded form sends its file name, like a native submit', async () => {
  document.body.innerHTML = `
    <form action="/test-api/echo" method="post" data-fetch data-target="#out">
      <input type="file" name="doc"><input name="title" value="Report"><button>Send</button>
    </form><div id="out"></div>`
  const dt = new DataTransfer()
  dt.items.add(new File(['x'], 'name only.txt'))
  document.querySelector<HTMLInputElement>('input[type=file]')!.files = dt.files
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => echo())
  expect(echo().contentType).toContain('application/x-www-form-urlencoded')
  expect(echo().body).toBe('doc=name+only.txt&title=Report')
})

it('data-fetch GET forms replace the action query like native forms', async () => {
  // Establish the native behavior with a real form submission in an isolated iframe.
  const iframe = document.createElement('iframe')
  document.body.append(iframe)
  iframe.contentDocument!.body.innerHTML = `<form action="${location.origin}/test-api/echo?q=old&stale=1"><input name="q" value="new"></form>`
  iframe.contentDocument!.querySelector('form')!.requestSubmit()
  await waitFor(() => expect(echo(iframe.contentDocument!).query).toEqual({ q: 'new' }))
  iframe.remove()

  document.body.innerHTML = '<form action="/search?q=old&stale=1" data-fetch><input name="q" value="new"></form>'
  const sent: Request[] = []
  const spy = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    sent.push(new Request(input, init))
    return new Response('ok')
  })
  try {
    document.querySelector('form')!.requestSubmit()
    await Promise.resolve()
    expect(new URL(sent[0].url).search).toBe('?q=new')
  } finally {
    spy.mockRestore()
  }
})

it('a real double-click on Save reaches the server once', async () => {
  const key = `dbl-${Date.now()}`
  document.body.innerHTML = `
    <form action="/test-api/save?key=${key}&ms=400" method="post" data-fetch data-target="#out">
      <button>Save</button>
    </form><div id="out"></div>`
  await userEvent.dblClick(document.querySelector('button')!)
  await waitFor(() => expect(document.querySelector('.saved')).not.toBeNull())
  const count = await fetch(`/test-api/count?key=${key}`).then((r) => r.text())
  expect(count).toBe('1')
  expect(location.pathname).not.toContain('/test-api/') // the second submit didn't go native
})

it('DELETE sends form values in the body, not the URL', async () => {
  document.body.innerHTML = `
    <form><input type="hidden" name="token" value="secret">
      <button type="button" data-delete="/test-api/echo" data-target="#out">Delete</button>
    </form><div id="out"></div>`
  await userEvent.click(document.querySelector('button')!)
  await waitFor(() => echo())
  expect(echo()).toMatchObject({ method: 'DELETE', query: {}, body: 'token=secret' })
})

it('a custom <dialog> confirm: real double click asks once, then sends the clicked button once', async () => {
  const original = config.confirm
  // An app-style confirm: a styled <dialog> that answers when one of its buttons is clicked.
  config.confirm = (message) =>
    new Promise<boolean>((resolve) => {
      const dialog = document.createElement('dialog')
      dialog.innerHTML = `<p>${message}</p><button value="no">Cancel</button><button value="yes">Delete</button>`
      dialog.addEventListener('click', (e) => {
        const b = (e.target as Element).closest('button')
        if (!b) return
        dialog.close()
        dialog.remove()
        resolve(b.value === 'yes')
      })
      document.body.append(dialog)
      dialog.showModal()
    })
  const before = events('mini:before')
  try {
    document.body.innerHTML = `
      <form action="/test-api/echo" method="post" data-fetch data-target="#out" data-confirm="Delete invoice?">
        <input name="id" value="42"><button name="op" value="delete">Delete</button>
      </form><div id="out">untouched</div>`
    const submit = document.querySelector('form button')!
    await userEvent.dblClick(submit)
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(1))
    expect(document.querySelector('dialog p')!.textContent).toBe('Delete invoice?')
    expect(location.pathname).not.toContain('/test-api/echo') // no native submit behind the dialog
    await userEvent.click(document.querySelector('dialog button[value="yes"]')!)
    await waitFor(() => expect(echo().method).toBe('POST'))
    expect(echo().body).toBe('id=42&op=delete')
    expect(before).toHaveLength(1)
    expect(document.querySelectorAll('dialog')).toHaveLength(0)
  } finally {
    before.off()
    config.confirm = original
  }
})

it('the README <dialog> confirm: Escape after an earlier yes means no', async () => {
  const original = config.confirm
  document.body.innerHTML = `
    <dialog id="confirm">
      <form method="dialog"><p></p><button value="no">Cancel</button><button value="yes">Delete</button></form>
    </dialog>
    <form action="/test-api/echo" method="post" data-fetch data-target="#out" data-confirm="Delete?">
      <button name="n" value="1">Delete</button>
    </form><div id="out">untouched</div>`
  // The README example, as written there.
  config.confirm = (message, source) =>
    new Promise<boolean>((resolve) => {
      const dialog = document.querySelector<HTMLDialogElement>('#confirm')!
      dialog.querySelector('p')!.textContent = message
      dialog.returnValue = '' // clear the last answer (some browsers keep it on Escape; Chromium clears it)
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true })
      dialog.showModal()
    })
  const before = events('mini:before')
  try {
    const submit = document.querySelector<HTMLButtonElement>('form[data-confirm] button')!
    const dialog = document.querySelector<HTMLDialogElement>('#confirm')!
    await userEvent.click(submit)
    await waitFor(() => expect(dialog.open).toBe(true))
    await userEvent.click(dialog.querySelector('button[value="yes"]')!)
    await waitFor(() => expect(echo().method).toBe('POST'))
    expect(before).toHaveLength(1)

    submit.click()
    await waitFor(() => expect(dialog.open).toBe(true))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog.open).toBe(false))
    await new Promise((r) => setTimeout(r, 150))
    expect(before).toHaveLength(1) // not sent again
  } finally {
    before.off()
    config.confirm = original
  }
})
