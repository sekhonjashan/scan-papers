// Page cleaning and PDF writing. The same steps as scan.go and pdf.go, checked against them by TestPhoneMatches.
// A page is { w, h, p }: width, height and one grey byte per pixel.
const LEVELS = [[2340, .6], [2340, .45], [1900, .45], [1650, .38]]
const TARGET = 8e6, LIMIT = 18e6
const grey = (w, h) => ({ w, h, p: new Uint8Array(w * h) })

// The paper is found in the grey photo. Each of the layers (just the grey one, or red, green and blue) is then
// cleaned the same way, which also takes the yellow of a lamp out of a colour page.
function cleanPage(photo, whole, turns, layers = [photo]) {
  const corners = whole ? null : findPaper(photo)
  return layers.map(layer => {
    let page = whiten(shrink(corners ? flatten(layer, corners) : layer, LEVELS[0][0]))
    for (let i = 0; i < turns % 4; i++) page = turnRight(page)
    return page
  })
}

// The corners (top left, top right, bottom right, bottom left) of a sheet lighter than what it lies on, or null.
function findPaper(full) {
  const small = shrink(full, 600), { w, h, p } = small, scale = full.w / w, limit = otsu(p)
  const label = new Int32Array(w * h), stack = new Int32Array(w * h)
  let best = 0, bestSize = 0, next = 0
  for (let start = 0; start < label.length; start++) {
    if (label[start] || p[start] <= limit) continue
    let size = 0, top = 0
    label[start] = ++next; stack[top++] = start
    while (top) {
      const i = stack[--top], x = i % w
      size++
      const visit = n => { if (!label[n] && p[n] > limit) { label[n] = next; stack[top++] = n } }
      if (x > 0) visit(i - 1)
      if (x < w - 1) visit(i + 1)
      if (i >= w) visit(i - w)
      if (i + w < label.length) visit(i + w)
    }
    if (size > bestSize) { best = next; bestSize = size }
  }
  if (bestSize < Math.floor(w * h * .15) || bestSize > Math.floor(w * h * .97)) return null

  const c = []
  let lowSum = Infinity, highSum = -Infinity, lowDiff = Infinity, highDiff = -Infinity
  for (let i = 0; i < label.length; i++) {
    if (label[i] !== best) continue
    const x = i % w, y = Math.floor(i / w), s = x + y, d = x - y
    if (s < lowSum) { lowSum = s; c[0] = [x, y] }
    if (s > highSum) { highSum = s; c[2] = [x, y] }
    if (d > highDiff) { highDiff = d; c[1] = [x, y] }
    if (d < lowDiff) { lowDiff = d; c[3] = [x, y] }
  }

  // The shape must really be a sheet: light just inside every edge, dark or off the photo just outside.
  const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, my = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4
  const isPaper = (x, y) => {
    x = Math.trunc(x + .5); y = Math.trunc(y + .5)
    return x >= 0 && y >= 0 && x < w && y < h && label[y * w + x] === best
  }
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = c[i], [bx, by] = c[(i + 1) % 4], length = Math.hypot(bx - ax, by - ay)
    if (length < Math.min(w, h) / 4) return null
    const nx = (by - ay) / length, ny = -(bx - ax) / length // Points outwards.
    if ((mx - ax) * nx + (my - ay) * ny > 0) return null
    let inside = 0, outside = 0, total = 0
    for (let t = .05; t <= .95; t += .02) {
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t
      total++
      if (isPaper(x - nx * 6, y - ny * 6)) inside++
      if (!isPaper(x + nx * 6, y + ny * 6)) outside++
    }
    if (inside * 100 < total * 85 || outside * 100 < total * 85) return null
  }
  return c.map(([x, y]) => { // Half a small pixel in, so no table shows at the edge.
    const dx = mx - x, dy = my - y, d = Math.hypot(dx, dy)
    return [(x + dx / d * 1.5 + .5) * scale, (y + dy / d * 1.5 + .5) * scale]
  })
}

function otsu(p) {
  const count = new Float64Array(256)
  let sum = 0, below = 0, belowSum = 0, bestScore = -1, best = 127
  for (const v of p) { count[v]++; sum += v }
  for (let i = 0; i < 256; i++) {
    below += count[i]; belowSum += i * count[i]
    if (!below || below === p.length) continue
    const gap = belowSum / below - (sum - belowSum) / (p.length - below), score = below * (p.length - below) * gap * gap
    if (score > bestScore) { bestScore = score; best = i }
  }
  return best
}

// Looks at the sheet straight from above.
function flatten(src, [[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const w = Math.trunc(Math.max(Math.hypot(x0 - x1, y0 - y1), Math.hypot(x3 - x2, y3 - y2)))
  const h = Math.trunc(Math.max(Math.hypot(x1 - x2, y1 - y2), Math.hypot(x0 - x3, y0 - y3)))
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, det = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det
  const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3
  const out = grey(w, h)
  for (let y = 0, i = 0; y < h; y++) {
    const v = (y + .5) / h
    for (let x = 0; x < w; x++, i++) {
      const u = (x + .5) / w, z = g * u + k * v + 1
      out.p[i] = sample(src, (a * u + b * v + x0) / z - .5, (d * u + e * v + y0) / z - .5)
    }
  }
  return out
}

function sample({ w, h, p }, x, y) {
  x = Math.max(0, Math.min(x, w - 1)); y = Math.max(0, Math.min(y, h - 1))
  const x0 = Math.trunc(x), y0 = Math.trunc(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1), fx = x - x0, fy = y - y0
  const top = p[y0 * w + x0] * (1 - fx) + p[y0 * w + x1] * fx, bottom = p[y1 * w + x0] * (1 - fx) + p[y1 * w + x1] * fx
  return Math.trunc(top * (1 - fy) + bottom * fy + .5)
}

// Averages pixels so the longest side is at most longSide.
function shrink(src, longSide) {
  const { w, h, p } = src, long = Math.max(w, h)
  if (long <= longSide) return src
  const nw = Math.max(1, Math.trunc(w * longSide / long + .5)), nh = Math.max(1, Math.trunc(h * longSide / long + .5))
  const mid = new Float32Array(nw * h), sum = new Float32Array(nw * nh), out = grey(nw, nh)
  spread(w, nw, (from, to, share) => { for (let y = 0; y < h; y++) mid[y * nw + to] += p[y * w + from] * share })
  spread(h, nh, (from, to, share) => { for (let x = 0; x < nw; x++) sum[to * nw + x] += mid[from * nw + x] * share })
  for (let i = 0; i < sum.length; i++) out.p[i] = Math.min(255, sum[i] + .5)
  return out
}

function spread(from, to, add) {
  const step = from / to
  for (let t = 0; t < to; t++) {
    const a = t * step, b = (t + 1) * step
    for (let f = Math.trunc(a); f < from && f < b; f++) {
      const part = Math.min(b, f + 1) - Math.max(a, f)
      if (part > 0) add(f, t, part / step)
    }
  }
}

// Evens out shadows, so paper is white and ink stays dark.
function whiten({ w, h, p }) {
  const tile = Math.max(8, Math.trunc(Math.max(w, h) / 40)), cols = Math.ceil(w / tile), rows = Math.ceil(h / tile)
  let paper = new Float64Array(cols * rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const values = []
    for (let y = r * tile; y < Math.min(h, (r + 1) * tile); y += 2)
      for (let x = c * tile; x < Math.min(w, (c + 1) * tile); x += 2) values.push(p[y * w + x])
    values.sort((a, b) => a - b)
    paper[r * cols + c] = values[Math.trunc(values.length * 85 / 100)]
  }
  paper = around(around(paper, cols, rows, true), cols, rows, false) // Dark stamps borrow from paper nearby, then soften.
  const level = { w: cols, h: rows, p: Uint8Array.from(paper, v => Math.max(v, 60)) }, out = grey(w, h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const v = p[i] / sample(level, (x + .5) / tile - .5, (y + .5) / tile - .5)
    out.p[i] = Math.max(0, Math.min(255, (v - .15) / (.92 - .15) * 255))
  }
  return out
}

function around(values, cols, rows, highest) {
  return values.map((_, i) => {
    const r = Math.trunc(i / cols), c = i % cols
    let sum = 0, n = 0, top = 0
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++)
      for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) { const v = values[y * cols + x]; sum += v; n++; top = Math.max(top, v) }
    return highest ? top : sum / n
  })
}

function turnRight({ w, h, p }) {
  const out = grey(h, w)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.p[x * h + h - 1 - y] = p[y * w + x]
  return out
}

// How many colours a JPEG holds: phones write grey pictures with three.
function jpegColours(b) {
  for (let i = 2; i + 9 < b.length && b[i] === 255; i += 2 + b[i + 2] * 256 + b[i + 3])
    if (b[i + 1] >= 0xC0 && b[i + 1] <= 0xC2) return b[i + 9]
  throw Error('unreadable JPEG')
}

// One picture on each page, untouched. pages: [{ w, h, jpeg }]
function writePDF(pages) {
  const text = new TextEncoder(), parts = [], offsets = []
  let size = 0
  const put = s => { const b = typeof s === 'string' ? text.encode(s) : s; parts.push(b); size += b.length }
  const object = (body, stream) => {
    offsets.push(size)
    put(`${offsets.length} 0 obj\n${body}\n`)
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n') }
    put('endobj\n')
  }
  put('%PDF-1.4\n%'); put(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 10]))
  object('<< /Type /Catalog /Pages 2 0 R >>')
  object(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R `).join('')}] /Count ${pages.length} >>`)
  pages.forEach(({ w, h, jpeg }, i) => {
    const scale = 595 / Math.min(w, h), pw = Math.trunc(w * scale + .5), ph = Math.trunc(h * scale + .5), n = 3 + i * 3 // A4 width in points.
    const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`
    object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`)
    object(`<< /Length ${draw.length} >>`, draw)
    object(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /${jpegColours(jpeg) === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg)
  })
  const start = size
  put(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join(''))
  put(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`)
  const out = new Uint8Array(size)
  let at = 0
  for (const b of parts) { out.set(b, at); at += b.length }
  return out
}

// The best quality that still makes a small file. draw(page, longSide, quality) gives { w, h, jpeg }.
async function buildPDF(pages, draw) {
  let smallest = null
  for (const [longSide, quality] of LEVELS) {
    const drawn = []
    let size = 0
    for (const page of pages) { // One at a time, to go easy on the phone's memory.
      const d = await draw(page, longSide, quality)
      drawn.push(d); size += d.jpeg.length
      if (size > LIMIT) break // Already hopeless at this quality.
    }
    if (drawn.length < pages.length) continue
    const pdf = writePDF(drawn)
    if (pdf.length <= TARGET) return pdf
    if (!smallest || pdf.length < smallest.length) smallest = pdf
  }
  if (!smallest || smallest.length > LIMIT) throw Error('There are too many pages for one email. Please do them in two parts.')
  return smallest
}

function fileName(subject) {
  return ([...subject.replace(/[\x00-\x1f/\\:*?"<>|]/g, ' ')].slice(0, 80).join('').replace(/^[ .]+|[ .]+$/g, '') || 'Scan') + '.pdf'
}

// Any language in an email heading, in pieces short enough for the rules of email.
function heading(text) {
  if (/^[ -~]*$/.test(text) && !text.includes('=?')) return text
  const words = ['']
  for (const letter of text) {
    if (new TextEncoder().encode(words.at(-1) + letter).length > 45) words.push('')
    words[words.length - 1] += letter
  }
  return words.map(w => `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(w)))}?=`).join('\r\n ')
}

const newEdge = () => 'scan-papers-' + [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16)).join('')
const oneLine = text => new TextDecoder().decode(new TextEncoder().encode(text)).replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim() // No line breaks in a heading.

// The PDF as one part of an email.
function pdfPart(edge, subject, pdf) {
  const name = fileName(oneLine(subject)), attached = /^[ -~]*$/.test(name) ? `filename="${name}"`
    : `filename*=UTF-8''${encodeURIComponent(name).replace(/['()*!]/g, c => '%' + c.charCodeAt(0).toString(16))}`
  const lines = []
  for (let i = 0; i < pdf.length; i += 57) lines.push(btoa(String.fromCharCode(...pdf.subarray(i, i + 57))))
  return `--${edge}\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${attached}\r\n\r\n${lines.join('\r\n')}\r\n`
}

// A draft with the PDF attached, as pieces of an email.
function draftMessage(subject, pdf) {
  const edge = newEdge()
  return [`MIME-Version: 1.0\r\nSubject: ${heading(oneLine(subject))}\r\nContent-Type: multipart/mixed; boundary=${edge}\r\n\r\n` +
    `--${edge}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n\r\n`, pdfPart(edge, subject, pdf), `--${edge}--\r\n`]
}

// An email he already started (as Gmail gives it) with the PDF added. What he typed is copied byte for byte, never rewritten.
function addToMessage(raw, subject, pdf) {
  const letters = s => Uint8Array.from(s, c => c.charCodeAt(0)) // One letter is one byte here.
  const text = atob(raw.replace(/-/g, '+').replace(/_/g, '/')), bytes = letters(text)
  const gap = /\r?\n\r?\n/.exec(text), from = gap ? gap.index + gap[0].length : text.length
  const fields = text.slice(0, gap ? gap.index : text.length).split(/\r?\n(?![ \t])/).filter(Boolean)
  const type = fields.find(f => /^content-type:/i.test(f)) || ''
  const inside = /^content-type:\s*multipart\/mixed/i.test(type) && /boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(type)
  if (inside) { // It has attachments already: go in after the last one.
    const edge = inside[1] || inside[2], end = text.lastIndexOf(`\n--${edge}--`) + 1
    if (end > from) return [bytes.subarray(0, end), pdfPart(edge, subject, pdf), bytes.subarray(end)]
  }
  const edge = newEdge(), about = f => /^content-/i.test(f)
  return [letters(fields.filter(f => !about(f) && !/^mime-version:/i.test(f)).map(f => f + '\r\n').join('') +
    `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=${edge}\r\n\r\n--${edge}\r\n` + fields.filter(about).map(f => f + '\r\n').join('') + '\r\n'),
  bytes.subarray(from), '\r\n' + pdfPart(edge, subject, pdf), `--${edge}--\r\n`]
}

if (typeof module !== 'undefined') module.exports = { cleanPage, findPaper, writePDF, buildPDF, draftMessage, addToMessage, fileName }
