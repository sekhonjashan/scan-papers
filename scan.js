// Page cleaning and PDF writing. The same steps as scan.go and pdf.go, checked against them by TestPhoneMatches,
// except findPaper, which is newer and better than the one in scan.go.
// A page is { w, h, p }: width, height and one grey byte per pixel.
const LEVELS = [[2340, .6], [2340, .45], [1900, .45], [1650, .38]]
const TARGET = 8e6, LIMIT = 18e6
const BORDER = .01 // Kept around the paper, as a share of the photo.
const grey = (w, h) => ({ w, h, p: new Uint8Array(w * h) })

// Cuts out the paper at these corners (null keeps the whole photo). Each of the layers (one grey, or red, green and
// blue) is cleaned the same way, which also takes the yellow of a lamp out of a colour page.
function cleanPage(layers, corners, turns) {
  return layers.map(layer => {
    let page = whiten(shrink(corners ? flatten(layer, corners) : layer, LEVELS[0][0]))
    for (let i = 0; i < turns % 4; i++) page = turnRight(page)
    return page
  })
}

// The corners (top left, top right, bottom right, bottom left) of the sheet, a little outside its edges, or null.
// It looks for the four straight lines where something light meets something darker, in any of the layers, so a
// pale desk, a shadow or a lamp does not fool it. When unsure it says null, and the whole photo is kept.
function findPaper(layers) {
  const small = layers.map(layer => shrink(layer, 480)), { w, h } = small[0], scale = layers[0].w / w, turn = Math.PI / 180
  const at = (p, x, y) => p[Math.max(0, Math.min(h - 1, Math.round(y))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))]

  // Every dot on a clean step from dark to light: how strong it is, and which way the light side lies (0 to 359 degrees).
  const strong = new Float32Array(w * h), way = new Int16Array(w * h).fill(-1)
  const any = new Float32Array(w * h), slope = new Int16Array(w * h).fill(-1) // The same for every step, clean or not.
  for (const { p } of small) for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x
    const gx = p[i + 1 - w] + 2 * p[i + 1] + p[i + 1 + w] - p[i - 1 - w] - 2 * p[i - 1] - p[i - 1 + w]
    const gy = p[i + w - 1] + 2 * p[i + w] + p[i + w + 1] - p[i - w - 1] - 2 * p[i - w] - p[i - w + 1]
    const g = Math.hypot(gx, gy)
    if (g < 16) continue
    const nx = gx / g, ny = gy / g, angle = (Math.round(Math.atan2(ny, nx) / turn) + 360) % 360
    if (g > any[i]) { any[i] = g; slope[i] = angle }
    if (g <= strong[i]) continue
    const light = Math.min(at(p, x + nx * 3, y + ny * 3), at(p, x + nx * 5, y + ny * 5), at(p, x + nx * 7, y + ny * 7))
    const dark = Math.max(at(p, x - nx * 3, y - ny * 3), at(p, x - nx * 5, y - ny * 5), at(p, x - nx * 7, y - ny * 7))
    if (light - dark < 5) continue
    strong[i] = g; way[i] = angle
  }

  // Dots on one line vote for it. A line is { a, r }: dots with x cos a + y sin a = r, light where it is more.
  const far = Math.ceil(Math.hypot(w, h)), votes = new Float32Array(360 * far * 2)
  const cos = Float64Array.from({ length: 360 }, (_, a) => Math.cos(a * turn)), sin = Float64Array.from({ length: 360 }, (_, a) => Math.sin(a * turn))
  for (let i = 0; i < way.length; i++) if (way[i] >= 0) for (let d = -6; d <= 6; d++) {
    const a = (way[i] + d + 360) % 360
    votes[a * far * 2 + Math.round(i % w * cos[a] + Math.trunc(i / w) * sin[a]) + far] += Math.min(strong[i], 80)
  }
  const apart = (a, b) => Math.abs((a - b + 540) % 360 - 180)
  // The best lines for the left, top, right and bottom, and the photo's own edge, as paper may run off it.
  const sides = [0, 90, 180, 270].map((middle, side) => {
    const lines = [{ a: middle, r: [0, 0, 1 - w, 1 - h][side], frame: true }], tried = []
    for (let d = -40; d <= 40; d++) {
      const a = (middle + d + 360) % 360
      for (let r = 1; r < far * 2 - 1; r++) {
        const v = votes[a * far * 2 + r]
        if (v > 600 && v >= votes[a * far * 2 + r - 1] && v >= votes[a * far * 2 + r + 1]) tried.push({ a, r: r - far, v })
      }
    }
    tried.sort((a, b) => b.v - a.v)
    for (const line of tried) {
      if (lines.length > 9) break
      if (!lines.some(l => !l.frame && apart(l.a, line.a) < 8 && Math.abs(l.r - line.r) < 7)) lines.push(line)
    }
    return lines.map(line => line.frame ? line : settle(line))
  })
  // Moves a line to the middle of the dots that voted for it.
  function settle(line) {
    let { a, r } = line
    for (const reach of [4, 2.5]) {
      let n = 0, mx = 0, my = 0, xx = 0, xy = 0, yy = 0
      const c = Math.cos(a * turn), s = Math.sin(a * turn)
      for (let i = 0; i < way.length; i++) {
        if (way[i] < 0) continue
        const x = i % w, y = Math.trunc(i / w)
        if (Math.abs(x * c + y * s - r) > reach || apart(way[i], a) > 15) continue
        const v = Math.min(strong[i], 80)
        n += v; mx += x * v; my += y * v; xx += x * x * v; xy += x * y * v; yy += y * y * v
      }
      if (!n) return line
      mx /= n; my /= n
      let b = Math.atan2(2 * (xy / n - mx * my), xx / n - mx * mx - (yy / n - my * my)) / 2 / turn + 90 // Across the line.
      if (apart(b, a) > 90) b += 180
      a = (b + 360) % 360; r = mx * Math.cos(a * turn) + my * Math.sin(a * turn)
    }
    return { ...line, a, r }
  }
  const cross = (l, m) => {
    const c = Math.cos(l.a * turn), s = Math.sin(l.a * turn), d = Math.cos(m.a * turn), t = Math.sin(m.a * turn), z = c * t - s * d
    return [(l.r * t - m.r * s) / z, (m.r * c - l.r * d) / z]
  }
  // How much of a side really has a step under it, and how far the paper bulges past the line.
  function look({ a, r, frame }, [ax, ay], [bx, by]) {
    if (frame) return { sure: .6, bulge: 0 }
    const c = Math.cos(a * turn), s = Math.sin(a * turn), out = []
    let seen = 0, total = 0
    for (let t = .02; t < 1; t += .02) {
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t
      if (x < 3 || y < 3 || x > w - 4 || y > h - 4) continue
      total++
      let most = -99
      for (let d = -5; d <= 5; d++) {
        const i = Math.round(y - s * d) * w + Math.round(x - c * d)
        if (way[i] >= 0 && apart(way[i], a) < 20) most = d
      }
      if (most > -99) { seen++; out.push(most) }
    }
    out.sort((a, b) => a - b)
    return { sure: total > 8 ? seen / total : 0, bulge: Math.max(0, out[Math.trunc(out.length * .95)] || 0) }
  }

  // The lightest dot around each dot: the paper behind any writing.
  const behind = small.map(({ p }) => {
    let from = p
    for (const step of [1, w]) {
      const to = new Uint8Array(p.length)
      for (let i = 0; i < p.length; i++) for (let d = -6; d <= 6; d++) to[i] = Math.max(to[i], from[i + d * step] || 0)
      from = to
    }
    return from
  })
  // Is there more paper with writing on it beyond this side? Then the line is only something printed on the page.
  function writing({ a, frame }, [ax, ay], [bx, by], cut) {
    if (frame) return false
    const c = Math.cos(a * turn), s = Math.sin(a * turn)
    let ink = 0, paper = 0, rays = 0
    for (let t = .04; t < .97; t += .02) {
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, level = behind.map(p => at(p, x + c * 7, y + s * 7))
      let gone = 0, plain = 0
      for (let d = 9; gone < 10 || cut; d++) { // Where paper runs off the photo, a dark picture may lie between.
        const u = Math.round(x - c * d), v = Math.round(y - s * d), i = v * w + u
        if (u < 0 || v < 0 || u >= w || v >= h) break
        if (behind.some((p, n) => p[i] < level[n] * .87)) { gone++; continue }
        gone = 0
        if (d < 17) plain++
        level.forEach((_, n) => { level[n] += (behind[n][i] - level[n]) * .1 })
        if (small.every(({ p }, n) => p[i] < behind[n][i] * .75)) ink++
      }
      rays++
      if (plain > 6) paper++
    }
    return ink > 12 || paper > rays * .1 && paper < rays * .9 // Paper beyond only part of it: the edge of a printed block.
  }
  // How far the paper's side runs on past a corner, as it does when the top of the page is printed dark.
  function runsOn({ a, frame }, [x, y], [fx, fy]) {
    if (frame) return 0
    const c = Math.cos(a * turn), s = Math.sin(a * turn), long = Math.hypot(x - fx, y - fy), dx = (x - fx) / long, dy = (y - fy) / long
    let end = 0
    for (let d = 3; d - end < 5 && d < long / 3; d++) {
      const u = x + dx * d, v = y + dy * d
      if (u < 3 || v < 3 || u > w - 4 || v > h - 4) break
      for (let e = -2; e <= 2; e++) {
        const i = Math.round(v + s * e) * w + Math.round(u + c * e)
        if (any[i] > 45 && Math.min(apart(slope[i], a), 180 - apart(slope[i], a)) < 12) { end = d; break }
      }
    }
    return end > 10 ? end : 0
  }

  const found = []
  for (const left of sides[0]) for (const top of sides[1]) for (const right of sides[2]) {
    if (apart(left.a, right.a) < 150 || apart(left.a, top.a) < 55 || apart(left.a, top.a) > 125) continue
    for (const bottom of sides[3]) {
      if (left.frame && top.frame && right.frame && bottom.frame || apart(top.a, bottom.a) < 150) continue
      const c = [cross(left, top), cross(top, right), cross(right, bottom), cross(bottom, left)]
      if (c.some(([x, y]) => x < -.08 * w || y < -.08 * h || x > 1.08 * w || y > 1.08 * h)) continue
      if (c.some(([x, y], i) => { const [u, v] = c[(i + 1) % 4], [m, n] = c[(i + 2) % 4]; return (u - x) * (n - v) - (v - y) * (m - u) <= 0 })) continue
      const area = c.reduce((sum, [x, y], i) => { const [u, v] = c[(i + 1) % 4]; return sum + x * v - u * y }, 0) / 2 / w / h
      if (area < .06) continue
      const lines = [top, right, bottom, left], seen = lines.map((l, i) => look(l, c[i], c[(i + 1) % 4]))
      if (seen.some((s, i) => !lines[i].frame && s.sure < (lines.some(l => l.frame) ? .8 : .55))) continue
      found.push({ lines, seen, c, score: seen.reduce((sum, s) => sum + s.sure, 0) / 4 + area * .25 })
    }
  }
  found.sort((a, b) => b.score - a.score)
  const best = found.slice(0, 60).find(({ lines, c }) => !lines.some((l, i) => writing(l, c[i], c[(i + 1) % 4], lines.some(l => l.frame))))
  if (!best) return null
  // A small border all round, so no edge of the paper is ever lost.
  const { lines, seen, c } = best, moved = lines.map((l, i) => {
    if (l.frame) return l
    const before = lines[(i + 3) % 4], after = lines[(i + 1) % 4], here = c[i], next = c[(i + 1) % 4]
    return { a: l.a, r: l.r - Math.max(w, h) * BORDER - seen[i].bulge - Math.max(runsOn(before, here, c[(i + 3) % 4]), runsOn(after, next, c[(i + 2) % 4])) }
  })
  return [[3, 0], [0, 1], [1, 2], [2, 3]].map(([i, j]) => cross(moved[i], moved[j]).map(v => (v + .5) * scale))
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
