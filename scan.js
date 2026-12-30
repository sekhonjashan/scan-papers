// Page cleaning and PDF writing. The same steps as scan.go and pdf.go, checked against them by TestPhoneMatches,
// except findPaper, tighten, which is newer and better than the one in scan.go.
// A page is { w, h, p }: width, height and one grey byte per pixel.
const LEVELS = [[2340, .6], [2340, .45], [1900, .45], [1650, .38]]
const TARGET = 8e6, LIMIT = 18e6
const BORDER = .013 // Kept around the paper, as a share of the photo.
const grey = (w, h) => ({ w, h, p: new Uint8Array(w * h) })

// Cuts out the paper at these corners (null keeps the whole photo). Each of the layers (one grey, or red, green and
// blue) is cleaned the same way, which also takes the yellow of a lamp out of a colour page.
function cleanPage(layers, corners, turns, bends) {
  return layers.map(layer => {
    let page = whiten(shrink(corners ? flatten(layer, corners, bends) : layer, LEVELS[0][0]))
    for (let i = 0; i < turns % 4; i++) page = turnRight(page)
    return page
  })
}

// The corners (top left, top right, bottom right, bottom left) of the sheet, a little outside its edges, or null.
// Two ways to look: findSheet sees the sheet as one pale patch, which copes with curled paper, blur and busy desks.
// This one looks for the four straight lines where something light meets something darker, in any of the layers, so a
// pale desk, a shadow or a lamp does not fool it. The sides must end at the corners: if they go on, the shape is only
// something printed on the page. When it is not sure it says null. With guess, it gives its best idea.
function findPaper(layers, guess = false) {
  const small = layers.map(layer => shrink(layer, 480)), { w, h } = small[0], scale = layers[0].w / w, turn = Math.PI / 180
  const apart = (a, b) => Math.abs((a - b + 540) % 360 - 180)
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

  const sheet = findSheet(small)

  // Dots on one line vote for it. A line is { a, r }: dots with x cos a + y sin a = r, light where it is more.
  const far = Math.ceil(Math.hypot(w, h)), votes = new Float32Array(360 * far * 2)
  const cos = Float64Array.from({ length: 360 }, (_, a) => Math.cos(a * turn)), sin = Float64Array.from({ length: 360 }, (_, a) => Math.sin(a * turn))
  for (let i = 0; i < way.length; i++) if (way[i] >= 0) for (let d = -6; d <= 6; d++) {
    const a = (way[i] + d + 360) % 360
    votes[a * far * 2 + Math.round(i % w * cos[a] + Math.trunc(i / w) * sin[a]) + far] += Math.min(strong[i], 80)
  }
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
  function cross(l, m) {
    const c = Math.cos(l.a * turn), s = Math.sin(l.a * turn), d = Math.cos(m.a * turn), t = Math.sin(m.a * turn), z = c * t - s * d
    return [(l.r * t - m.r * s) / z, (m.r * c - l.r * d) / z]
  }
  // How much of a side really has a step under it, and how far the paper bulges past the line.
  function look({ a, r, frame }, [ax, ay], [bx, by]) {
    if (frame) return { sure: .75, bulge: 0 }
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

  // Is there one even colour past just one side, unlike the desk past the others? It may be the page's own dark top.
  // If only one of its sides could be followed, it is safer to ask than to cut.
  function letterhead({ lines, c }) {
    return lines.some((l, i) => {
      if (l.frame || !oneColour(l, c[i], c[(i + 1) % 4]) || !strange({ lines, c }, i)) return false
      const on = [runsOn(lines[(i + 3) % 4], c[i], c[(i + 3) % 4]), runsOn(lines[(i + 1) % 4], c[(i + 1) % 4], c[(i + 2) % 4])]
      return Math.max(...on) > 0 && Math.min(...on) === 0 // Only one side could be followed.
    })
  }
  // Is what lies just past this side unlike the desk past the others?
  function strange({ lines, c }, i) {
    const past = lines.map((l, i) => {
      const [ax, ay] = c[i], [bx, by] = c[(i + 1) % 4], dx = Math.cos(l.a * turn) * 9, dy = Math.sin(l.a * turn) * 9
      return small.map(({ p }) => [.2, .35, .5, .65, .8].map(t => at(p, ax + (bx - ax) * t - dx, ay + (by - ay) * t - dy)).sort((a, b) => a - b)[2])
    }), others = past.filter((_, j) => j !== i && !lines[j].frame)
    return others.length > 1 && others.every(o => Math.max(...o.map((v, n) => Math.abs(v - past[i][n]))) > 15)
  }
  // Is it one even colour just past this side?
  function oneColour({ a }, [ax, ay], [bx, by]) {
    const c = Math.cos(a * turn), s = Math.sin(a * turn), jumps = []
    let last = null
    for (let t = .05; t < .96; t += .03) {
      const now = small.map(({ p }) => at(p, ax + (bx - ax) * t - c * 9, ay + (by - ay) * t - s * 9))
      if (last) jumps.push(Math.max(...now.map((v, n) => Math.abs(v - last[n]))))
      last = now
    }
    return jumps.filter(v => v < 18).length > jumps.length * .85
  }
  // How far the paper's side runs on past a corner, as it does when the top of the page is printed dark.
  function runsOn({ a, frame }, [x, y], [fx, fy]) {
    if (frame) return 0
    const c = Math.cos(a * turn), s = Math.sin(a * turn), long = Math.hypot(x - fx, y - fy), dx = (x - fx) / long, dy = (y - fy) / long
    let end = 0, off = 0 // It may curve a little.
    for (let d = 3; d - end < 9 && d < long / 3; d++) {
      let best = 25, step = null
      for (let e = off - 2; e <= off + 2; e++) {
        const u = x + dx * d + c * e, v = y + dy * d + s * e, i = Math.round(v) * w + Math.round(u)
        if (u < 3 || v < 3 || u > w - 4 || v > h - 4) continue
        const g = any[i] - 6 * Math.abs(e - off)
        if (g > best && Math.min(apart(slope[i], a), 180 - apart(slope[i], a)) < 18) { best = g; step = e }
      }
      if (step !== null) { end = d; off = step }
    }
    return end > 10 ? end : 0
  }

  // Does this side of the paper carry on past a corner? Then the corner is only something printed on the page.
  function goesOn({ a, frame }, [x, y], [fx, fy]) {
    if (frame) return 0
    const c = Math.cos(a * turn), s = Math.sin(a * turn), long = Math.hypot(x - fx, y - fy), dx = (x - fx) / long, dy = (y - fy) / long
    const firm = Array.from({ length: 19 }, (_, n) => { // How strong the side itself is. Wood grain is weaker.
      const u = fx + (x - fx) * (n + 1) / 20, v = fy + (y - fy) * (n + 1) / 20
      return Math.max(...[-2, -1, 0, 1, 2].map(e => { const a = Math.round(u + c * e), b = Math.round(v + s * e); return a < 0 || b < 0 || a >= w || b >= h ? 0 : strong[b * w + a] }))
    }).sort((a, b) => a - b)[9] * .4
    let seen = 0, all = 0
    for (let d = 8; d < 8 + Math.max(20, long * .15); d += 2) {
      const u = x + dx * d, v = y + dy * d
      if (u < 4 || v < 4 || u > w - 5 || v > h - 5) break
      all++
      for (let e = -4; e <= 4; e++) {
        const i = Math.round(v + s * e) * w + Math.round(u + c * e)
        if (way[i] >= 0 && strong[i] > firm && apart(way[i], a) < 15) { seen++; break }
      }
    }
    return all > 5 ? seen / all : 0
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
      if (area < .06 || !likeSheet(c)) continue
      const lines = [top, right, bottom, left], mx = c.reduce((sum, p) => sum + p[0], 0) / 4, my = c.reduce((sum, p) => sum + p[1], 0) / 4
      if (lines.some(l => mx * Math.cos(l.a * turn) + my * Math.sin(l.a * turn) < l.r)) continue // Inside out: a dark picture on a page.
      const seen = lines.map((l, i) => look(l, c[i], c[(i + 1) % 4]))
      if (seen.some((s, i) => !lines[i].frame && s.sure < (lines.some(l => l.frame) ? .8 : .55))) continue
      const more = lines.map((l, i) => l.frame ? 0 : Math.min(goesOn(lines[(i + 3) % 4], c[i], c[(i + 3) % 4]), goesOn(lines[(i + 1) % 4], c[(i + 1) % 4], c[(i + 2) % 4])))
      found.push({ lines, seen, c, score: seen.reduce((sum, s) => sum + s.sure, 0) / 4 + area * .25 - Math.max(...more) * .5 })
    }
  }
  found.sort((a, b) => b.score - a.score)
  // Sure when both ways see the same sheet, or when no other shape comes close.
  const best = found[0], unlike = (c, d) => Math.max(...c.map(([x, y], i) => Math.hypot(x - d[i][0], y - d[i][1]))) / w
  if (guess) return best || sheet ? finish(best || sheet) : null
  if (best && !letterhead(best)) {
    // An edge that is seen beats the edge of the photo. A smaller shape inside this one matters less: no paper is lost.
    const rival = f => unlike(f.c, best.c) > .08 && !f.lines.every((l, i) => l === best.lines[i] || l.frame)
    const inside = f => f.lines.every((l, i) => {
      const { a, r, frame } = best.lines[i], [x, y] = f.c[i], [u, v] = f.c[(i + 1) % 4]
      return l.frame || frame || (x + u) / 2 * Math.cos(a * turn) + (y + v) / 2 * Math.sin(a * turn) > r - w * .02
    })
    const clear = !found.some(f => rival(f) && f.score > best.score - (inside(f) ? .015 : .04))
    if (sheet && unlike(sheet.c, best.c) < .05 || best.score > 1 && clear) return finish(best)
  }
  return sheet && sheet.score > 3.2 && !letterhead(sheet) ? finish(sheet) : null

  // A small border all round, for tighten to look in.
  function finish({ lines, seen, c }) {
    const past = (before, after, l, here, next, i) => {
      const one = runsOn(before, here, c[(i + 3) % 4]), other = runsOn(after, next, c[(i + 2) % 4])
      // A dark top is only believed when it is one even colour, unlike the desk, and both of its sides run on.
      if (!one || !other || !strange({ lines, c }, i) || !oneColour(l, here, next)) return 0
      return Math.min(one, other)
    }
    const moved = lines.map((l, i) => {
    if (l.frame) return l
    const before = lines[(i + 3) % 4], after = lines[(i + 1) % 4], here = c[i], next = c[(i + 1) % 4]
    return { a: l.a, r: l.r - Math.max(w, h) * BORDER - seen[i].bulge - past(before, after, l, here, next, i) }
  })
  return [[3, 0], [0, 1], [1, 2], [2, 3]].map(([i, j]) => cross(moved[i], moved[j]).map(v => (v + .5) * scale)) }
}

// A closer look around corners that are nearly right: { corners, bends } right along the paper's edge. Each side is a
// line that may curve, as paper does. A side that cannot be seen well stays where it was.
function tighten(layers, corners) {
  const small = layers.map(layer => shrink(layer, 1200)), { w, h } = small[0], scale = layers[0].w / w, long = Math.max(w, h)
  const c = corners.map(p => p.map(v => v / scale)), out = Math.round(long * .012), reach = Math.round(long * .06), N = 60, wide = out + reach + 1
  const tone = (x, y) => { const i = Math.round(y) * w + Math.round(x); return x < 0 || y < 0 || x > w - 1 || y > h - 1 ? null : small.map(({ p }) => p[i]) }
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1]
  const sides = c.map(([x, y], i) => {
    const [u, v] = c[(i + 1) % 4], size = Math.hypot(u - x, v - y), nx = (y - v) / size, ny = (u - x) / size // Inwards.
    const step = new Float32Array(N * wide), soft = new Float32Array(N * wide)
    let all = 0
    for (let n = 0; n < N; n++) {
      const t = (n + .5) / N, px = x + (u - x) * t, py = y + (v - y) * t, p = Array.from({ length: wide + 6 }, (_, k) => {
        const v = tone(px + nx * (k - 3 - out), py + ny * (k - 3 - out))
        return v ? v.reduce((a, b) => a + b) / v.length : NaN // All colours together: the pattern of a cloth shows less.
      })
      let any = false
      for (let k = 0; k < wide; k++) {
        const g = (p[k + 4] + p[k + 5] + p[k + 6] - p[k] - p[k + 1] - p[k + 2]) / 3 // Darker outside, lighter inside.
        if (g === g) any = true
        if (g > 6) step[n * wide + k] = Math.min(g, 30)
      }
      for (let k = 0; k < wide; k++) soft[n * wide + k] = Math.max(step[n * wide + k], k ? step[n * wide + k - 1] : 0, k < wide - 1 ? step[n * wide + k + 1] : 0)
      if (any) all++
    }
    if (all < N * .6) return null // Off the photo.
    const score = (from, to, bend, map, skip) => {
      let sum = 0
      for (let n = 0; n < N; n += skip) {
        const t = (n + .5) / N, k = Math.round(from + (to - from) * t - bend * 4 * t * (1 - t))
        if (k >= 0 && k < wide) sum += map[n * wide + k]
      }
      return sum * skip
    }
    const tried = []
    for (let from = 0; from < wide; from += 3) for (let to = 0; to < wide; to += 3) for (let bend = -reach * .8; bend <= reach * .8; bend += 3) tried.push({ from, to, bend, score: score(from, to, bend, soft, 3) })
    const most = tried.reduce((m, l) => Math.max(m, l.score), 0)
    if (most < all * 3) return null
    // The outermost good line is the paper. Lines further in are printed on it.
    const depth = l => (l.from + l.to) / 2 - l.bend * .67, near = tried.filter(l => l.score > most * .8), edge = near.reduce((m, l) => Math.min(m, depth(l)), 1e9)
    const rough = near.filter(l => depth(l) < edge + 8).reduce((a, b) => b.score > a.score ? b : a)
    let line = null
    for (let from = rough.from - 3; from <= rough.from + 3; from++) for (let to = rough.to - 3; to <= rough.to + 3; to++) for (let bend = rough.bend - 3; bend <= rough.bend + 3; bend++) {
      const now = score(from, to, bend, step, 1)
      if (!line || now > line.score) line = { from, to, bend, score: now }
    }
    // The colour just outside.
    const past = [.2, .35, .5, .65, .8].map(t => { const k = line.from + (line.to - line.from) * t - line.bend * 4 * t * (1 - t) - out - 12; return tone(x + (u - x) * t + nx * k, y + (v - y) * t + ny * k) }).filter(v => v)
    return { nx, ny, from: line.from - out, to: line.to - out, bend: line.bend, deep: depth(line) - out, past: past.length > 2 && small.map((_, n) => middle(past.map(v => v[n]))), even: past.filter(v => small.every((_, n) => Math.abs(v[n] - past[past.length >> 1][n]) < 20)).length > 3 }
  })
  // Far in, and what lies outside is one colour, unlike the desk past the other sides: that is the page's own dark top, so it stays.
  sides.forEach((s, i) => {
    const others = sides.filter((o, j) => o && o.past && j !== i)
    if (s && s.past && s.even && s.deep > long * .02 && others.length > 1 && others.every(o => Math.max(...o.past.map((v, n) => Math.abs(v - s.past[n]))) > 25)) s.stay = true
  })
  const hair = long * .0025 // About half a millimetre inside the edge, so no line of desk shows.
  const lines = c.map(([x, y], i) => {
    const s = sides[i], [u, v] = c[(i + 1) % 4]
    return s && !s.stay ? [x + s.nx * (s.from + hair), y + s.ny * (s.from + hair), u + s.nx * (s.to + hair), v + s.ny * (s.to + hair)] : [x, y, u, v]
  })
  const cross = ([a, b, d, e], [m, n, p, q]) => {
    const z = (a - d) * (n - q) - (b - e) * (m - p), k = a * e - b * d, l = m * q - n * p
    return [(k * (m - p) - (a - d) * l) / z, (k * (n - q) - (b - e) * l) / z]
  }
  return { corners: lines.map((l, i) => cross(lines[(i + 3) % 4], l).map(v => v * scale)), bends: sides.map(s => s && !s.stay ? s.bend * scale : 0) }
}

// Finds the sheet as one pale, even patch in the middle of the photo. It tries many ways to tell the patch from the
// desk, puts a four-sided shape around each, and gives the shape that fits best: { lines, seen, c, score }, or null.
function findSheet(photo) {
  const small = photo.map(layer => shrink(layer, 320)), { w, h } = small[0], size = w * h, scale = photo[0].w / w
  // The most (or least) of the dots around each dot.
  const around = (from, reach, pick) => {
    for (const step of [1, w]) {
      const to = new Uint8Array(size), end = step === 1 ? w : h
      for (let i = 0; i < size; i++) {
        const here = step === 1 ? i % w : Math.trunc(i / w)
        let v = from[i]
        for (let d = Math.max(-reach, -here); d <= reach && here + d < end; d++) v = pick(v, from[i + d * step])
        to[i] = v
      }
      from = to
    }
    return from
  }
  const even = small.map(({ p }) => around(around(p, 4, Math.max), 4, Math.min)) // The paper without its writing.
  const least = new Uint8Array(size), mean = new Uint8Array(size), step = new Uint8Array(size)
  for (let i = 0; i < size; i++) {
    const v = even.map(p => p[i]), x = i % w
    least[i] = Math.min(...v); mean[i] = v.reduce((a, b) => a + b) / v.length
    if (x && x < w - 1 && i >= w && i < size - w) step[i] = Math.min(255, 2 * Math.max(...even.map(p => Math.hypot(p[i + 1] - p[i - 1], p[i + w] - p[i - w]))))
  }
  const ways = [8, 12, 16, 22, 30, 42, 60].map(t => i => step[i] < t) // No step inside the patch,
  for (const p of [least, mean]) for (let t = 50; t < 245; t += 8) ways.push(i => p[i] >= t) // or all of it this light.

  const area = c => Math.abs(c.reduce((sum, [x, y], i) => { const [u, v] = c[(i + 1) % c.length]; return sum + x * v - u * y }, 0)) / 2
  const found = []
  for (const inside of ways) {
    const mask = around(Uint8Array.from({ length: size }, (_, i) => inside(i) ? 1 : 0), 3, Math.min) // Cuts thin bridges to other pale things.
    const patch = middlePatch(mask, w, h)
    if (patch.length < size * .1) continue
    const from = new Int32Array(h).fill(w), to = new Int32Array(h).fill(-1), dots = []
    for (const i of patch) { const y = Math.trunc(i / w), x = i % w; from[y] = Math.min(from[y], x); to[y] = Math.max(to[y], x) }
    let filled = 0
    for (let y = 0; y < h; y++) if (to[y] >= 0) { // The 3 puts back what the mask lost.
      filled += to[y] - from[y] + 7
      dots.push([from[y] - 3, y - 3], [from[y] - 3, y + 3], [to[y] + 3, y - 3], [to[y] + 3, y + 3])
    }
    const c = fourSides(outline(dots), area)
    if (!c) continue
    const share = area(c) / size, fill = Math.min(1, filled / area(c))
    if (share < .12 || share > 1.02 || fill < .8 || !likeSheet(c)) continue
    // Each side should have something darker beyond it.
    const sides = c.map(([x, y], i) => {
      const [u, v] = c[(i + 1) % 4], long = Math.hypot(u - x, v - y), nx = (y - v) / long, ny = (u - x) / long
      let good = 0, all = 0, off = 0
      for (let t = .06; t < .95; t += .02) {
        const px = x + (u - x) * t, py = y + (v - y) * t, ox = Math.round(px - nx * 4), oy = Math.round(py - ny * 4)
        if (ox < 1 || oy < 1 || ox > w - 2 || oy > h - 2) { off++; continue }
        all++
        if ([3, 6, 9].some(d => {
          const a = Math.round(px + nx * d), b = Math.round(py + ny * d), i = b * w + a, o = oy * w + ox
          return a >= 0 && b >= 0 && a < w && b < h && (mean[i] - mean[o] > 5 || least[i] - least[o] > 7)
        })) good++
      }
      const frame = off > all // The paper runs off the photo here.
      return { line: { a: (Math.atan2(ny, nx) * 180 / Math.PI + 360) % 360, r: ((x + .5) * nx + (y + .5) * ny) * scale - .5 * (nx + ny), frame }, sure: frame ? .55 : good / all }
    })
    const sure = sides.map(s => s.sure)
    found.push({ c, lines: sides.map(s => s.line), seen: sides.map(() => ({ bulge: 0 })), score: fill * 1.5 + sure.reduce((a, b) => a + b) / 4 + Math.min(...sure) * .5 + share * .3 })
  }
  // A shape found in many ways is the likeliest.
  const again = f => found.filter(g => g.c.every(([x, y], i) => Math.hypot(x - f.c[i][0], y - f.c[i][1]) < w * .035)).length
  const best = found.map(f => ({ ...f, score: f.score + Math.min(again(f), 8) * .04 })).sort((a, b) => b.score - a.score)[0]
  return best ? { ...best, c: best.c.map(p => p.map(v => (v + .5) * scale - .5)) } : null
}

// A sheet seen at a slant is still about as wide at one end as at the other.
function likeSheet(c) {
  const [a, b, d, e] = c.map(([x, y], i) => Math.hypot(c[(i + 1) % 4][0] - x, c[(i + 1) % 4][1] - y))
  return Math.min(a / d, d / a, b / e, e / b) > .4
}

// The dots of the biggest joined-up patch that reaches the middle of the photo.
function middlePatch(mask, w, h) {
  const seen = new Uint8Array(w * h), queue = new Int32Array(w * h)
  let best = []
  for (let y = Math.trunc(h * .3); y < h * .7; y += 6) for (let x = Math.trunc(w * .3); x < w * .7; x += 6) {
    const start = y * w + x
    if (!mask[start] || seen[start]) continue
    let n = 0
    const add = i => { if (mask[i] && !seen[i]) { seen[i] = 1; queue[n++] = i } }
    add(start)
    for (let k = 0; k < n; k++) {
      const i = queue[k], u = i % w
      if (u) add(i - 1)
      if (u < w - 1) add(i + 1)
      if (i >= w) add(i - w)
      if (i < w * h - w) add(i + w)
    }
    if (n > best.length) best = queue.slice(0, n)
  }
  return best
}

// The outer corners of a set of dots, going right along the top.
function outline(dots) {
  dots.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = list => {
    const out = []
    for (const [x, y] of list) {
      while (out.length > 1 && (out.at(-1)[0] - out.at(-2)[0]) * (y - out.at(-2)[1]) - (out.at(-1)[1] - out.at(-2)[1]) * (x - out.at(-2)[0]) <= 0) out.pop()
      out.push([x, y])
    }
    return out.slice(0, -1)
  }
  return [...half(dots), ...half([...dots].reverse())]
}

// Drops the least useful side, again and again, until four are left. The shape only ever grows, so no paper is lost.
function fourSides(c, area) {
  c = [...c]
  while (c.length > 4) {
    let cut = null
    for (let i = 0; i < c.length; i++) {
      const [a, b, d, e] = [-1, 0, 1, 2].map(n => c[(i + n + c.length) % c.length])
      const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - e[0], v = d[1] - e[1], z = x * v - y * u
      if (Math.abs(z) < 1e-6) continue
      const t = ((e[0] - a[0]) * v - (e[1] - a[1]) * u) / z, s = ((e[0] - a[0]) * y - (e[1] - a[1]) * x) / z
      if (t < 1 || s < 1) continue
      const corner = [a[0] + x * t, a[1] + y * t], more = area([b, corner, d])
      if (!cut || more < cut.more) cut = { i, corner, more }
    }
    if (!cut) return null
    c[cut.i] = cut.corner
    c.splice((cut.i + 1) % c.length, 1)
  }
  if (c.length < 4) return null
  const first = c.reduce((best, [x, y], i) => x + y < c[best][0] + c[best][1] ? i : best, 0)
  return [...c.slice(first), ...c.slice(0, first)]
}

// Looks at the sheet straight from above. The bends say how far the middle of each side curves out.
function flatten(src, [[x0, y0], [x1, y1], [x2, y2], [x3, y3]], bends = [0, 0, 0, 0]) {
  const w = Math.trunc(Math.max(Math.hypot(x0 - x1, y0 - y1), Math.hypot(x3 - x2, y3 - y2)))
  const h = Math.trunc(Math.max(Math.hypot(x1 - x2, y1 - y2), Math.hypot(x0 - x3, y0 - y3)))
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, det = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det
  const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3
  const out = grey(w, h), [top, right, bottom, left] = bends.map((bend, i) => {
    const [[m, n], [p, q]] = [[[x0, y0], [x1, y1]], [[x1, y1], [x2, y2]], [[x2, y2], [x3, y3]], [[x3, y3], [x0, y0]]][i], long = Math.hypot(p - m, q - n)
    return [(q - n) / long * bend * 4, (m - p) / long * bend * 4]
  })
  for (let y = 0, i = 0; y < h; y++) {
    const v = (y + .5) / h
    for (let x = 0; x < w; x++, i++) {
      const u = (x + .5) / w, z = g * u + k * v + 1
      const s = u * (1 - u) * (1 - v), t = u * (1 - u) * v, l = v * (1 - v) * (1 - u), m = v * (1 - v) * u
      out.p[i] = sample(src, (a * u + b * v + x0) / z - .5 + top[0] * s + bottom[0] * t + left[0] * l + right[0] * m,
        (d * u + e * v + y0) / z - .5 + top[1] * s + bottom[1] * t + left[1] * l + right[1] * m)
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
  const tile = Math.max(2, Math.trunc(Math.max(w, h) / 290)), cols = Math.ceil(w / tile), rows = Math.ceil(h / tile)
  let paper = new Float64Array(cols * rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const values = []
    for (let y = r * tile; y < Math.min(h, (r + 1) * tile); y += 2)
      for (let x = c * tile; x < Math.min(w, (c + 1) * tile); x += 2) values.push(p[y * w + x])
    values.sort((a, b) => a - b)
    paper[r * cols + c] = values[Math.trunc(values.length * 85 / 100)]
  }
  // Ink and stamps borrow from paper nearby. The second step puts the edge of a shadow back where it was, so the
  // shadow of a hand or the phone goes too. Then soften.
  const least = list => Math.min(...list), most = list => Math.max(...list)
  paper = around(around(paper, cols, rows, 10, most), cols, rows, 10, least)
  paper = around(paper, cols, rows, 1, list => list.reduce((sum, v) => sum + v, 0) / list.length)
  const level = { w: cols, h: rows, p: Uint8Array.from(paper, v => Math.max(v, 60)) }, out = grey(w, h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const v = p[i] / sample(level, (x + .5) / tile - .5, (y + .5) / tile - .5)
    out.p[i] = Math.max(0, Math.min(255, (v - .15) / (.92 - .15) * 255))
  }
  return out
}

// Joins each value with those up to reach away, first along the rows, then along the columns.
function around(values, cols, rows, reach, join) {
  const across = values.map((_, i) => { const c = i % cols; return join(values.subarray(i - Math.min(reach, c), i + Math.min(reach, cols - 1 - c) + 1)) })
  return across.map((_, i) => {
    const r = Math.trunc(i / cols), list = []
    for (let y = Math.max(0, r - reach); y <= Math.min(rows - 1, r + reach); y++) list.push(across[y * cols + i % cols])
    return join(list)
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

if (typeof module !== 'undefined') module.exports = { cleanPage, findPaper, tighten, writePDF, buildPDF, draftMessage, addToMessage, fileName }
