const CLIENT = '774910381389-hopqge42nothj4kbrjr5oobkhglha6kq.apps.googleusercontent.com'
const SCOPE = 'https://www.googleapis.com/auth/gmail.compose'
const GMAIL = 'https://gmail.googleapis.com/'
const $ = id => document.getElementById(id)
const count = n => n === 1 ? '1 page' : n + ' pages'
let pages = []   // { id, photo, view, whole, turns }, kept on this phone until Gmail has the draft.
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
async function clean(photo, whole, turns) {
  const { canvas, pen } = await canvasOf(photo, 3000), { width: w, height: h } = canvas, { data } = pen.getImageData(0, 0, w, h)
  if (w < 50 || h < 50) throw Error('too small')
  const p = new Uint8Array(w * h)
  for (let i = 0; i < p.length; i++) p[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114 + 500) / 1000
  const page = cleanPage({ w, h, p }, whole, turns)
  canvas.width = page.w; canvas.height = page.h
  const out = pen.createImageData(page.w, page.h)
  for (let i = 0; i < page.p.length; i++) { out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = page.p[i]; out.data[i * 4 + 3] = 255 }
  pen.putImageData(out, 0, 0)
  return jpegOf(canvas, .92)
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
  $('label').textContent = pages.length ? 'Take next photo' : 'Take photo'
  $('draft').hidden = !pages.length
  const address = localStorage.getItem('gmail')
  $('who').hidden = !address; $('address').textContent = address || ''
}
function look() { $('large').src = urls[pages.indexOf(open)]; $('whole').textContent = open.whole ? 'Cut out paper' : 'Whole photo' }
const ready = () => pages.length ? show('', count(pages.length) + ' ready', 'Tap a page to check it. Take the next one, or put them in Gmail.') : show('', 'Photograph each page', 'Then put them all in one Gmail draft.')
const paint = () => new Promise(done => setTimeout(done, 50)) // Lets the words appear before the hard work.

$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  show('busy', 'Cleaning the page…', 'Please wait a moment.')
  await paint()
  try {
    const page = { whole: false, turns: 0 }
    page.photo = await jpegOf((await canvasOf(await file.arrayBuffer(), 3000)).canvas, .88)
    page.view = await clean(page.photo, false, 0)
    try { page.id = await change(s => s.add(page)) }
    catch { show('bad', 'Page not saved', 'This phone has no room for it. Put your pages in Gmail first, or free some space.'); return }
    pages.push(page)
    render()
    show('good', `Page ${pages.length} is ready ✓`, 'Take the next one, or put them in Gmail.')
  } catch { show('bad', 'Please take it again', 'That photo could not be read.') }
  finally { $('file').value = '' }
}
async function redo(whole, turns) {
  const buttons = [...$('view').querySelectorAll('button')]
  buttons.forEach(b => b.disabled = true)
  try {
    const next = { ...open, whole, turns, view: await clean(open.photo, whole, turns) }
    await change(s => s.put(next))
    Object.assign(open, next)
    render(); look()
  } catch { $('view').close(); show('bad', 'That did not work', 'Your page is unchanged.') }
  finally { buttons.forEach(b => b.disabled = false) }
}
$('turn').onclick = () => redo(open.whole, (open.turns + 1) % 4)
$('whole').onclick = () => redo(!open.whole, open.turns)
$('done').onclick = () => $('view').close()
$('remove').onclick = async () => {
  if (!confirm('Remove this page?')) return
  try { await change(s => s.delete(open.id)); pages = pages.filter(p => p !== open); render(); ready() }
  catch { show('bad', 'That did not work', 'The page is still here.') }
  $('view').close()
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
async function makeDraft() {
  show('busy', 'Making the PDF…', 'Please keep this page open.')
  await paint()
  let pdf
  try { pdf = await buildPDF(pages, drawForPDF) }
  catch (problem) { show('bad', 'PDF not made', (problem.message.startsWith('There are') ? problem.message : 'Please try again.') + ' Your pages are safe.'); return }
  show('busy', 'Putting it in Gmail…', 'Please keep this page open.')
  const date = new Date(), month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.getMonth()]
  try {
    const made = await gmail('upload/gmail/v1/users/me/drafts?uploadType=media',
      { method: 'POST', headers: { 'Content-Type': 'message/rfc822' }, body: new Blob(draftMessage(`Scan ${date.getDate()} ${month} ${date.getFullYear()}`, pdf)) })
    if (!made.id) throw Error('no draft')
  } catch (problem) {
    token = '' // A refused key can look just like no internet here, so the next press always signs in afresh.
    show('bad', 'Not in Gmail yet', (problem.status === 401 ? 'Google asks you to sign in again. Press the green button.'
      : problem.status ? `Gmail said no (${problem.status}). Please try again later.` : 'Check the internet, then press the green button again.') + ' Your pages are safe.')
    return
  }
  const sent = pages.length
  try { await change(s => s.clear()); pages = [] } catch {} // If this fails the pages simply stay.
  render()
  show('good', 'Your draft is ready ✓', `${count(sent)}. On your computer, open Gmail, then Drafts.`)
  try {
    const { emailAddress } = await gmail('gmail/v1/users/me/profile')
    localStorage.setItem('gmail', emailAddress)
    render()
  } catch {} // Only used to show which Gmail it is.
}
$('draft').onclick = () => token && Date.now() < until ? makeDraft() : signIn()
$('other').onclick = () => { localStorage.removeItem('gmail'); token = ''; render(); ready() }

// ---- Start, or come back from Google ----
;(async () => {
  const back = new URLSearchParams(location.hash.slice(1)), returned = back.has('state') || back.has('error'), wanted = localStorage.getItem('state')
  if (returned) { history.replaceState(null, '', location.pathname); localStorage.removeItem('state') } // Keeps the key out of the address and history.
  try { pages = await wait((await store).transaction('pages').objectStore('pages').getAll()) }
  catch { show('bad', 'Pages cannot be kept', 'Please open this page in Safari, not in a private tab.'); return }
  render(); ready()
  if (!returned) return
  if (!wanted || back.get('state') !== wanted) show('bad', 'Please sign in again', 'Press the green button. Your pages are safe.')
  else if (back.get('error')) show('bad', 'Sign-in not finished', 'Press the green button to try again. Your pages are safe.')
  else if (!(back.get('scope') || '').split(' ').includes(SCOPE)) show('bad', 'Gmail was not allowed', 'Press the green button again and tick the Gmail box.')
  else { token = back.get('access_token') || ''; until = Date.now() + (Number(back.get('expires_in')) - 300) * 1000; if (token && pages.length) makeDraft() }
})()
