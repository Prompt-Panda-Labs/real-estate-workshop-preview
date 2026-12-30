// Opens the locked files in the visitor's own browser. The key never leaves the browser.
// lock.mjs fills in FOLDERS (the locked top-level folders) when it copies this file.
const FOLDERS = /^(site|app|videos|sessions|rules|scenarios|world)(\/|$)/
const HOURS = 24
const base = new URL(self.registration.scope).pathname
let held = null // { key, until, list }
const small = new Map() // opened files, so that a video does not have to be opened again for every jump

function shelf(mode, work) {
  return new Promise((done, stop) => {
    const r = indexedDB.open('real-estate-workshop-preview', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('key')
    r.onerror = () => stop(r.error)
    r.onsuccess = () => {
      const t = r.result.transaction('key', mode), q = work(t.objectStore('key'))
      t.oncomplete = () => { r.result.close(); done(q.result) }
      t.onerror = () => stop(t.error)
    }
  })
}

async function unlock(key, file) {
  const res = await fetch(base + file, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`${file}: ${res.status}`)
  const b = await res.arrayBuffer()
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, key, b.slice(12))
}

async function hold(key, until) {
  const list = JSON.parse(new TextDecoder().decode(await unlock(key, 'list.bin')))
  held = { key, until, list }
}

async function ready() {
  if (!held) {
    const saved = await shelf('readonly', s => s.get('key'))
    if (saved && saved.until > Date.now()) await hold(saved.key, saved.until)
  }
  if (held && held.until < Date.now()) { held = null; small.clear(); await shelf('readwrite', s => s.delete('key')) }
  return held
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))

self.addEventListener('message', e => {
  const say = x => e.ports[0].postMessage(x)
  e.waitUntil((async () => {
    try {
      if (e.data.do === 'open') {
        const until = Date.now() + HOURS * 3600e3
        small.clear()
        await hold(e.data.key, until)
        await shelf('readwrite', s => s.put({ key: e.data.key, until }, 'key'))
        say('open')
      } else if (e.data.do === 'lock') {
        held = null; small.clear()
        await shelf('readwrite', s => s.delete('key'))
        say('locked')
      } else say(await ready().catch(() => null) ? 'open' : 'locked')
    } catch (x) { say(x.name === 'OperationError' ? 'wrong' : 'failed') }
  })())
})

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (u.origin !== location.origin) return
  const at = decodeURIComponent(u.pathname)
  if (!at.startsWith(base)) return
  const name = at.slice(base.length)
  if (FOLDERS.test(name)) e.respondWith(answer(e.request, name))
})

async function answer(request, name) {
  const h = await ready().catch(() => null)
  if (!h) return request.mode === 'navigate' ? Response.redirect(base, 302) : new Response('Locked', { status: 403 })
  if (!name.includes('/')) return Response.redirect(`${base}${name}/`, 302)
  if (name.endsWith('/')) name += 'index.html'
  const entry = h.list[name]
  if (!entry) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
  const [id, type] = entry
  let data = small.get(id)
  if (!data) {
    data = await unlock(h.key, `locked/${id}`)
    small.set(id, data)
    let total = 0
    for (const v of small.values()) total += v.byteLength
    for (const [k, v] of small) { if (total < 60e6 || k === id) break; small.delete(k); total -= v.byteLength }
  }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
  if (range && (range[1] || range[2])) { // browsers ask for videos in pieces
    const size = data.byteLength
    const from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const to = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    return new Response(data.slice(from, to + 1), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': String(to - from + 1) } })
  }
  return new Response(data, { headers })
}
