const VERSION = 11 // Raise it with every change, here and in all ?v= numbers in scan.html.
const CLIENT = '774910381389-hopqge42nothj4kbrjr5oobkhglha6kq.apps.googleusercontent.com'
const SCOPE = 'https://www.googleapis.com/auth/gmail.compose'
const GMAIL = 'https://gmail.googleapis.com/'
const $ = id => document.getElementById(id)
const count = n => n === 1 ? '1 page' : n + ' pages'
let pages = []   // { id, photo, view, size, whole, turns, colour, corners, guess }, kept on this phone until Gmail has the draft.
let open = null  // The page being looked at.
let token = ''   // Google's one-hour key. Never stored.
let until = 0    // When that key runs out.

function show(kind, big, small = '') { document.body.className = kind; $('big').textContent = big; $('small').textContent = small }

// ---- Pages kept on this phone ----
const wait = request => new Promise((good, bad) => { request.onsuccess = () => good(request.result); request.onerror = () => bad(request.error) })
const store = (async () => {
  const request = indexedDB.open('scan-papers', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('pages', { keyPath: 'id', autoIncrement: true })
  return wait(request)
})()
store.catch(() => {}) // Reported when it is first used.
const change = async work => {
  const deal = (await store).transaction('pages', 'readwrite'), done = new Promise((good, bad) => { deal.oncomplete = good; deal.onabort = deal.onerror = () => bad(deal.error) })
  const request = work(deal.objectStore('pages'))
  await done
  return request.result
}

// ---- Pictures ----
async function canvasOf(bytes, longSide) {
  const url = URL.createObjectURL(new Blob([bytes])), image = new Image()
  try {
    image.src = url
    await image.decode()
    const scale = Math.min(1, longSide / Math.max(image.naturalWidth, image.naturalHeight)), canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale)
    const pen = canvas.getContext('2d', { willReadFrequently: true })
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(image, 0, 0, canvas.width, canvas.height)
    return { canvas, pen }
  } finally { URL.revokeObjectURL(url) }
}
async function jpegOf(canvas, quality) {
  const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', quality))
  canvas.width = canvas.height = 0 // Phones are slow to free this by themselves.
  if (!blob || blob.type !== 'image/jpeg') throw Error('no picture')
  return blob.arrayBuffer()
}
// The cleaned page, and how much room it takes in the PDF.
async function clean(photo, whole, turns, colour, known) {
  const { canvas, pen } = await canvasOf(photo, 3000), { width: w, height: h } = canvas, { data } = pen.getImageData(0, 0, w, h)
  if (w < 50 || h < 50) throw Error('too small')
  const p = new Uint8Array(w * h)
  for (let i = 0; i < p.length; i++) p[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114 + 500) / 1000
  const layer = n => ({ w, h, p: p.map((_, i) => data[i * 4 + n]) })
  const layers = [layer(0), layer(1), layer(2)], rough = whole ? null : known || findPaper(layers) // Colour helps to find the edges.
  const { corners, bends } = rough ? tighten(layers, rough) : { corners: null }
  const maybe = whole || corners ? null : findPaper(layers, true), guess = maybe && tighten(layers, maybe).corners // Where he can start from by hand.
  const [red, green = red, blue = red] = cleanPage(colour ? layers : [{ w, h, p }], corners, turns, bends), page = red
  canvas.width = page.w; canvas.height = page.h
  const out = pen.createImageData(page.w, page.h)
  for (let i = 0; i < page.p.length; i++) { out.data[i * 4] = red.p[i]; out.data[i * 4 + 1] = green.p[i]; out.data[i * 4 + 2] = blue.p[i]; out.data[i * 4 + 3] = 255 }
  pen.putImageData(out, 0, 0)
  const view = await jpegOf(canvas, .92)
  return { view, corners, guess, size: (await drawForPDF({ view }, ...LEVELS[0])).jpeg.length }
}
async function drawForPDF(page, longSide, quality) {
  const { canvas } = await canvasOf(page.view, longSide), { width: w, height: h } = canvas
  return { w, h, jpeg: new Uint8Array(await jpegOf(canvas, quality)) }
}

// ---- Screen ----
let urls = []
function render() {
  urls.forEach(URL.revokeObjectURL)
  urls = pages.map(p => URL.createObjectURL(new Blob([p.view], { type: 'image/jpeg' })))
  $('pages').replaceChildren(...pages.map((page, i) => {
    const button = document.createElement('button'), image = new Image(), number = document.createElement('span')
    button.setAttribute('aria-label', `Look at page ${i + 1}`)
    image.src = urls[i]; image.alt = ''; number.textContent = i + 1
    button.append(image, number)
    button.onclick = () => { open = page; look(); $('view').showModal() }
    return button
  }))
  $('camera').classList.toggle('first', !pages.length)
  $('dock').classList.toggle('glass', !!pages.length)
  $('label').textContent = pages.length ? 'Take next photo' : 'Take photo'
  $('draft').hidden = $('name').hidden = !pages.length
  const address = localStorage.getItem('gmail')
  $('who').hidden = !address; $('address').textContent = address || ''
}
function look() { $('large').src = urls[pages.indexOf(open)]; $('how').textContent = open.whole ? 'Cut out paper' : 'Whole photo' }
const room = bytes => bytes < 1e6 ? Math.max(1, Math.round(bytes / 1e3)) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB'
const total = () => 'About ' + room(Math.min(TARGET, pages.reduce((sum, p) => sum + p.size, 0))) // Bigger sets are squeezed to fit.
const ready = () => pages.length ? show('', count(pages.length) + ' ready', `${total()}. Tap a page to check it. Take the next one, or put them in Gmail.`) : show('', 'Photograph each page', 'Then put them all in one Gmail draft.')
const paint = () => new Promise(done => setTimeout(done, 50)) // Lets the words appear before the hard work.

$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  show('busy', 'Cleaning the page…', 'Please wait a moment.')
  await paint()
  try {
    const page = { whole: false, turns: 0, colour: $('colour').checked }
    page.photo = await jpegOf((await canvasOf(await file.arrayBuffer(), 3000)).canvas, .88)
    Object.assign(page, await clean(page.photo, false, 0, page.colour))
    try { page.id = await change(s => s.add(page)) }
    catch { show('bad', 'Page not saved', 'This phone has no room for it. Put your pages in Gmail first, or free some space.'); return }
    pages.push(page)
    render()
    $('pages').lastChild.classList.add('fresh')
    $('pages').scrollLeft = 1e6
    show('good', `Page ${pages.length} is ready`, page.corners ? `${total()} so far. Take the next one, or put them in Gmail.` : 'I could not see the paper’s edges. Tap the page to set them.')
    if (page.guess) { open = page; look(); $('adjust').click() } // Not sure enough to cut by itself, so he checks.
  } catch { show('bad', 'Please take it again', 'That photo could not be read.') }
  finally { $('file').value = '' }
}
async function redo(whole, turns, corners) {
  const buttons = [...document.querySelectorAll('dialog button')]
  buttons.forEach(b => b.disabled = true)
  try {
    const next = { ...open, whole, turns, ...await clean(open.photo, whole, turns, open.colour, corners) }
    await change(s => s.put(next))
    Object.assign(open, next)
    render(); look(); ready()
  } catch { $('edges').close(); $('view').close(); show('bad', 'That did not work', 'Your page is unchanged.') }
  finally { buttons.forEach(b => b.disabled = false) }
}
async function recolour() {
  const colour = $('colour').checked
  localStorage.setItem('colour', colour ? 'yes' : '')
  try {
    for (const [i, page] of pages.entries()) {
      if (page.colour === colour) continue
      show('busy', colour ? 'Changing to colour…' : 'Changing to black and white…', `Page ${i + 1} of ${pages.length}`)
      await paint()
      const next = { ...page, colour, ...await clean(page.photo, page.whole, page.turns, colour, page.corners) }
      await change(s => s.put(next))
      Object.assign(page, next)
    }
    ready()
  } catch { show('bad', 'Not all pages changed', 'Your pages are safe. Please try again.') }
  render()
}
$('grey').onchange = $('colour').onchange = recolour
$('subject').oninput = () => localStorage.setItem('subject', $('subject').value) // Google's sign-in leaves this page.
$('subject').onkeydown = e => { if (e.key === 'Enter') $('subject').blur() }
const today = () => { const d = new Date(); return `Scan ${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getFullYear()}` }
$('turn').onclick = () => redo(open.whole, (open.turns + 1) % 4, open.corners)
$('whole').onclick = () => redo(!open.whole, open.turns)

// ---- Setting the edges by hand ----
let box = null // { w, h, c: the four corners in the photo, held }
$('adjust').onclick = async () => {
  const image = $('photo'), url = URL.createObjectURL(new Blob([open.photo]))
  image.src = url
  try { await image.decode() } catch { URL.revokeObjectURL(url); return }
  const w = image.naturalWidth, h = image.naturalHeight, inside = ([x, y]) => [Math.max(0, Math.min(w, x)), Math.max(0, Math.min(h, y))]
  box = { w, h, c: open.corners || open.guess ? (open.corners || open.guess).map(inside) : [[0, 0], [w, 0], [w, h], [0, h]] }
  $('lines').setAttribute('viewBox', `0 0 ${w} ${h}`)
  $('zoom').style.backgroundImage = `url(${url})`
  $('edges').showModal()
  drawEdges()
}
$('edges').onclose = () => setTimeout(() => { // Once the sheet has slid away.
  if ($('edges').open) return
  URL.revokeObjectURL($('photo').src); $('photo').removeAttribute('src'); $('zoom').style.backgroundImage = ''
}, 500)
// The eight places to hold: four corners, then the middle of the top, right, bottom and left.
const holds = c => [...c, ...c.map(([x, y], i) => [(x + c[(i + 1) % 4][0]) / 2, (y + c[(i + 1) % 4][1]) / 2])]
function drawEdges() {
  const { c, w, h } = box, dot = w / $('photo').clientWidth, text = c.map(p => p.join()).join(' ') // One dot of the screen, in the photo.
  $('sheet').setAttribute('points', text)
  $('shade').setAttribute('d', `M0 0H${w}V${h}H0ZM${text.replace(/ /g, 'L')}Z`)
  holds(c).forEach(([x, y], i) => {
    const knob = $('knobs').children[i]
    knob.setAttribute('cx', x); knob.setAttribute('cy', y); knob.setAttribute('r', dot * (i < 4 ? 15 : 10))
  })
}
$('stage').onpointerdown = e => {
  const area = $('photo').getBoundingClientRect(), dot = box.w / area.width, x = (e.clientX - area.left) * dot, y = (e.clientY - area.top) * dot
  const far = holds(box.c).map(([u, v]) => Math.hypot(u - x, v - y) / dot), held = far.indexOf(Math.min(...far))
  if (far[held] > 60) return
  e.preventDefault()
  $('stage').setPointerCapture(e.pointerId)
  box.held = { held, x, y, dot, area, from: box.c }
}
$('stage').onpointermove = e => {
  if (!box?.held) return
  const { held, x, y, dot, area, from } = box.held, { w, h } = box
  let dx = (e.clientX - area.left) * dot - x, dy = (e.clientY - area.top) * dot - y
  const move = held < 4 ? [held] : [held - 4, (held - 3) % 4]
  for (const i of move) { dx = Math.max(-from[i][0], Math.min(w - from[i][0], dx)); dy = Math.max(-from[i][1], Math.min(h - from[i][1], dy)) }
  const next = from.map(([u, v], i) => move.includes(i) ? [u + dx, v + dy] : [u, v])
  // The shape must stay a sheet: every corner turns the same way, and no side gets tiny.
  const good = next.every(([u, v], i) => {
    const [m, n] = next[(i + 1) % 4], [p, q] = next[(i + 2) % 4]
    return Math.hypot(m - u, n - v) > w / 10 && (m - u) * (q - n) - (n - v) * (p - m) > w * h / 200
  })
  if (good) { box.c = next; drawEdges() }
  // A closer look, away from the finger that hides it.
  const [u, v] = holds(box.c)[held], zoom = $('zoom'), size = 130, more = 2.5 / dot
  zoom.hidden = false
  zoom.style.left = u < w / 2 ? 'auto' : '0'; zoom.style.right = u < w / 2 ? '0' : 'auto'
  zoom.style.backgroundSize = `${w * more}px ${h * more}px`
  zoom.style.backgroundPosition = `${size / 2 - u * more}px ${size / 2 - v * more}px`
}
$('stage').onpointerup = $('stage').onpointercancel = () => { if (box) box.held = null; $('zoom').hidden = true }
$('use').onclick = async () => { const { c } = box; await redo(false, open.turns, c); $('edges').close() }
$('back').onclick = () => $('edges').close()
$('done').onclick = () => $('view').close()
$('remove').onclick = async () => {
  if (!confirm('Remove this page?')) return
  try { await change(s => s.delete(open.id)); pages = pages.filter(p => p !== open); render(); ready() }
  catch { show('bad', 'That did not work', 'The page is still here.') }
  $('view').close()
}

$('clear').onclick = async () => {
  if (pages.length && !confirm(`Remove ${count(pages.length)} and start again?`)) return
  try { await change(s => s.clear()); pages = [] } catch { show('bad', 'That did not work', 'Your pages are still here.'); return }
  localStorage.removeItem('subject'); $('subject').value = ''
  render(); ready()
}

// ---- Gmail ----
function signIn() {
  const state = crypto.randomUUID(), address = localStorage.getItem('gmail')
  localStorage.setItem('state', state)
  show('busy', 'Opening Google…', 'Your pages are safe on this phone.')
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: CLIENT, redirect_uri: location.origin + location.pathname,
    response_type: 'token', scope: SCOPE, state, ...(address ? { login_hint: address } : { prompt: 'select_account' }) })
}
async function gmail(path, options = {}) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 180000)
  try {
    const answer = await fetch(GMAIL + path, { ...options, signal: stop.signal, headers: { Authorization: 'Bearer ' + token, ...options.headers } })
    if (!answer.ok) throw Object.assign(Error('refused'), { status: answer.status })
    return await answer.json()
  } finally { clearTimeout(timer) }
}
function refused(problem) {
  token = '' // A refused key can look just like no internet here, so the next press always signs in afresh.
  show('bad', 'Not in Gmail yet', (problem.status === 401 ? 'Google asks you to sign in again. Press Put in Gmail draft.'
    : problem.status === 404 ? 'That email is no longer in Drafts. Press Put in Gmail draft and choose again.'
    : problem.status ? `Gmail said no (${problem.status}). Please try again later.` : 'Check the internet, then press Put in Gmail draft again.') + ' Your pages are safe.')
}
const DRAFTS = 'gmail/v1/users/me/drafts'
const header = (draft, name) => (draft.message.payload.headers || []).filter(h => h.name.toLowerCase() === name).map(h => h.value).join(', ')

// Which email? A new one, or one he already started on the computer.
async function choose() {
  show('busy', 'Looking in Gmail…', 'Please wait a moment.')
  let found
  try {
    const { drafts = [] } = await gmail(DRAFTS + '?maxResults=8')
    found = (await Promise.all(drafts.map(d => gmail(`${DRAFTS}/${d.id}?format=metadata`).catch(problem => { if (problem.status !== 404) throw problem })))).filter(Boolean)
  } catch (problem) { refused(problem); return }
  if (!found.length) { makeDraft(); return }
  ready()
  found.sort((a, b) => b.message.internalDate - a.message.internalDate)
  $('drafts').replaceChildren(...found.map(draft => {
    const button = document.createElement('button'), title = document.createElement('b'), more = document.createElement('span'), to = header(draft, 'to')
    title.textContent = header(draft, 'subject') || 'No subject'
    more.textContent = (to ? 'To ' + to.replace(/\s*<[^>]*>/g, '').replace(/"/g, '') + ' · ' : '') +
      new Date(Number(draft.message.internalDate)).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    button.append(title, more)
    button.onclick = () => { $('where').close(); makeDraft(draft.id) }
    return button
  }))
  $('where').showModal()
  $('where').scrollTop = 0
}

// Everything he wrote: who it goes to, the conversation it belongs to, and the words.
function written(draft) {
  const words = part => [/^text\//.test(part.mimeType) && !part.filename ? part.body?.data || '' : '', ...(part.parts || []).map(words)].join('')
  return JSON.stringify([draft.message.threadId, ...['to', 'cc', 'bcc', 'subject', 'in-reply-to', 'references'].map(n => header(draft, n)), words(draft.message.payload)])
}
// Adds the PDF to an email he started. Says whether Gmail still has every word of it.
async function addTo(id, name, pdf) {
  const [before, { message }] = await Promise.all([gmail(`${DRAFTS}/${id}?format=full`), gmail(`${DRAFTS}/${id}?format=raw`)])
  if (message.raw.length * .75 + pdf.length * 1.37 > 25e6) throw Error('too big') // Gmail's limit is for the finished email.
  const edge = newEdge(), body = [`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ id, message: { threadId: message.threadId } })}\r\n--${edge}\r\nContent-Type: message/rfc822\r\n\r\n`,
    ...addToMessage(message.raw, name, pdf), `\r\n--${edge}--\r\n`]
  await gmail(`upload/${DRAFTS}/${id}?uploadType=multipart`, { method: 'PUT', headers: { 'Content-Type': `multipart/related; boundary=${edge}` }, body: new Blob(body) })
  return gmail(`${DRAFTS}/${id}?format=full`).then(after => written(after) === written(before), () => false)
}
async function makeDraft(id) {
  show('busy', 'Making the PDF…', 'Please keep this page open.')
  await paint()
  let pdf, same = true
  try { pdf = await buildPDF(pages, drawForPDF) }
  catch (problem) { show('bad', 'PDF not made', (problem.message.startsWith('There are') ? problem.message : 'Please try again.') + ' Your pages are safe.'); return }
  show('busy', id ? 'Adding it to your email…' : 'Putting it in Gmail…', 'Please keep this page open.')
  const name = $('subject').value.trim() || today()
  try {
    if (id) same = await addTo(id, name, pdf)
    else if (!(await gmail(`upload/${DRAFTS}?uploadType=media`, { method: 'POST', headers: { 'Content-Type': 'message/rfc822' }, body: new Blob(draftMessage(name, pdf)) })).id) throw Error('no draft')
  } catch (problem) {
    if (problem.message === 'too big') show('bad', 'Too big for that email', 'It already has large attachments. Press Put in Gmail draft and choose New email. Your pages are safe.')
    else refused(problem)
    return
  }
  const sent = pages.length
  try { await change(s => s.clear()); pages = [] } catch {} // If this fails the pages simply stay.
  localStorage.removeItem('subject'); $('subject').value = ''
  render()
  if (id) show('good', 'Added to your email', `${count(sent)}, ${room(pdf.length)}. On your computer, open it again from Drafts` + (same ? '.' : ' and read it through before you send it.'))
  else show('good', 'Your draft is ready', `${count(sent)}, ${room(pdf.length)}. On your computer, open Gmail, then Drafts.`)
  try {
    const { emailAddress } = await gmail('gmail/v1/users/me/profile')
    localStorage.setItem('gmail', emailAddress)
    render()
  } catch {} // Only used to show which Gmail it is.
}
$('draft').onclick = () => token && Date.now() < until ? choose() : signIn()
$('new').onclick = () => { $('where').close(); makeDraft() }
$('cancel').onclick = () => $('where').close()
$('other').onclick = () => { localStorage.removeItem('gmail'); token = ''; render(); ready() }

// ---- Every button answers the finger ----
document.addEventListener('pointerdown', e => {
  const button = e.target.closest('button, .button, fieldset label')
  if (!button) return
  const area = button.getBoundingClientRect()
  button.style.setProperty('--x', e.clientX - area.left + 'px'); button.style.setProperty('--y', e.clientY - area.top + 'px')
  button.classList.remove('tap'); button.getBoundingClientRect() // Starts the movement again on a quick second tap.
  button.classList.add('tap')
  clearTimeout(button.rest); button.rest = setTimeout(() => button.classList.remove('tap'), 750)
})
document.addEventListener('touchstart', () => {}, { passive: true }) // Without this, iPhones do not show a button being pressed.

// ---- Start, or come back from Google ----
$('version').textContent = 'Version ' + VERSION
;(async () => {
  const back = new URLSearchParams(location.hash.slice(1)), returned = back.has('state') || back.has('error'), wanted = localStorage.getItem('state')
  if (returned) { history.replaceState(null, '', location.pathname); localStorage.removeItem('state') } // Keeps the key out of the address and history.
  try { pages = await wait((await store).transaction('pages').objectStore('pages').getAll())
    for (const p of pages) p.size ??= p.view.byteLength / 2 } // A guess, for pages from before sizes were kept.
  catch { show('bad', 'Pages cannot be kept', 'Please open this page in Safari, not in a private tab.'); return }
  $(localStorage.getItem('colour') ? 'colour' : 'grey').checked = true
  $('subject').value = localStorage.getItem('subject') || ''; $('subject').placeholder = today()
  render(); ready()
  if (!returned) { if (pages.length) show('', count(pages.length) + ' from last time', 'Not in Gmail yet. Put them in Gmail, or press New.'); return }
  if (!wanted || back.get('state') !== wanted) show('bad', 'Please sign in again', 'Press Put in Gmail draft. Your pages are safe.')
  else if (back.get('error')) show('bad', 'Sign-in not finished', 'Press Put in Gmail draft to try again. Your pages are safe.')
  else if (!(back.get('scope') || '').split(' ').includes(SCOPE)) show('bad', 'Gmail was not allowed', 'Press Put in Gmail draft again and tick the Gmail box.')
  else { token = back.get('access_token') || ''; until = Date.now() + (Number(back.get('expires_in')) - 300) * 1000; if (token && pages.length) choose() }
})()
