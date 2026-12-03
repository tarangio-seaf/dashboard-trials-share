/* D1 bat records trial: filters, merged buffers and hectares, linked charts. Runs entirely in the browser.
   Data: window.BAT_DATA, set by loader.js from the user's own CSV files (read in the browser, never uploaded),
   or by data/bats.js when it has been built locally (tools/build_data.py). Test categories are random: not real. */
"use strict";

const DATA = window.BAT_DATA;
const SP = { GB: "Ghost Bat", PLNB: "Pilbara Leaf-nosed Bat" };
const CATS = [1, 2, 3, 4, 5, 0];
const catName = c => (c ? "Cat " + c : "No category");
const fmt = n => Math.round(n).toLocaleString("en-AU");
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------- state ---------- */
const S = {
  src: DATA.records.some(r => r.src === "mock" && !r.f.includes("outside")) ? "mock" : "ala", km: 10, unc: true, sp: { GB: true, PLNB: true }, cats: new Set(CATS),
  from: "", to: "", undated: true, points: true, comp: null,
};

/* ---------- projection: sinusoidal (equal-area) centred on the Pilbara ---------- */
const R = 6371007.2, RAD = Math.PI / 180, LON0 = 118.2;
const proj = (lon, lat) => [R * (lon - LON0) * RAD * Math.cos(lat * RAD), R * lat * RAD];
for (const r of DATA.records) { [r.x, r.y] = proj(r.lon, r.lat); r.id = DATA.records.indexOf(r); }

const inSource = r => r.src === S.src && !r.f.includes("outside");
const dateOK = r => (r.d ? (!S.from || r.d >= S.from) && (!S.to || r.d <= S.to) : S.undated);
const hasUnc = () => S.src === "ala";
const radiusOf = r => S.km * 1000 + (S.unc && hasUnc() && r.unc ? r.unc : 0);
function selected(skip) {
  return DATA.records.filter(r => inSource(r) && S.sp[r.sp]
    && (skip === "cat" || S.cats.has(r.cat)) && (skip === "date" || dateOK(r)));
}

/* ---------- union-find ---------- */
function UF(n) { const p = Int32Array.from({ length: n }, (_, i) => i);
  const find = i => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
  return { find, union(a, b) { a = find(a); b = find(b); if (a === b) return false; p[a] = b; return true; } }; }

/* Pairs of records closer than `reach` (spatial hash), as [i, j, dist]. */
function pairs(pts, reach) {
  const h = new Map(), out = [];
  pts.forEach((p, i) => { const k = Math.floor(p.x / reach) + "," + Math.floor(p.y / reach);
    (h.get(k) || h.set(k, []).get(k)).push(i); });
  pts.forEach((p, i) => {
    const cx = Math.floor(p.x / reach), cy = Math.floor(p.y / reach);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of h.get((cx + dx) + "," + (cy + dy)) || []) if (j > i) {
        const d = Math.hypot(p.x - pts[j].x, p.y - pts[j].y); if (d <= reach) out.push([i, j, d]);
      }
    }
  });
  return out;
}

/* Stamp circles onto a grid in the equal-area projection; returns cell counts per label. */
function stamp(pts, rad, labelOf, cell) {
  if (!pts.length) return { cells: [], total: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  pts.forEach((p, i) => { const r = rad[i]; x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r); });
  const W = Math.ceil((x1 - x0) / cell) + 1, H = Math.ceil((y1 - y0) / cell) + 1, g = new Int32Array(W * H);
  pts.forEach((p, k) => {
    const r = rad[k], r2 = r * r, lab = labelOf(k) + 1;
    const i0 = Math.max(0, Math.floor((p.x - r - x0) / cell)), i1 = Math.min(W - 1, Math.ceil((p.x + r - x0) / cell));
    const j0 = Math.max(0, Math.floor((p.y - r - y0) / cell)), j1 = Math.min(H - 1, Math.ceil((p.y + r - y0) / cell));
    for (let j = j0; j <= j1; j++) { const dy = y0 + (j + .5) * cell - p.y, dy2 = dy * dy; if (dy2 > r2) continue; const row = j * W;
      for (let i = i0; i <= i1; i++) { const dx = x0 + (i + .5) * cell - p.x; if (dx * dx + dy2 <= r2) g[row + i] = lab; } }
  });
  const cells = []; let total = 0;
  for (let k = 0; k < g.length; k++) if (g[k]) { cells[g[k] - 1] = (cells[g[k] - 1] || 0) + 1; total++; }
  return { cells, total };
}

/* ---------- analysis at the chosen distance ---------- */
function analyse(sel) {
  const rad = sel.map(radiusOf), n = sel.length;
  const uf = UF(n), maxR = Math.max(0, ...rad);
  for (const [i, j, d] of pairs(sel, 2 * maxR || 1)) if (d <= rad[i] + rad[j]) uf.union(i, j);
  const rootIx = new Map(), comps = [];
  sel.forEach((r, i) => { const root = uf.find(i);
    if (!rootIx.has(root)) { rootIx.set(root, comps.length); comps.push({ members: [] }); }
    comps[rootIx.get(root)].members.push(i); });
  const compOf = sel.map((_, i) => rootIx.get(uf.find(i)));
  const cellHa = 250 * 250 / 1e4;
  const g = stamp(sel, rad, k => compOf[k], 250);
  comps.forEach((c, k) => { c.ha = (g.cells[k] || 0) * cellHa; });
  // comps sorted largest first, numbered in that order
  const order = comps.map((c, k) => k).sort((a, b) => comps[b].ha - comps[a].ha);
  const rank = new Map(order.map((k, i) => [k, i + 1])); comps.forEach((c, k) => { c.no = rank.get(k); });
  const spHa = {};
  for (const sp of ["GB", "PLNB"]) {
    const ix = sel.map((r, i) => (r.sp === sp ? i : -1)).filter(i => i >= 0);
    spHa[sp] = ix.length ? stamp(ix.map(i => sel[i]), ix.map(i => rad[i]), () => 0, 250).total * cellHa : 0;
  }
  const sumHa = rad.reduce((a, r) => a + Math.PI * r * r / 1e4, 0);
  return { sel, rad, comps, compOf, totalHa: g.total * cellHa, spHa, sumHa };
}

/* ---------- buffer distance curve, 1 to 50 km (1 km grid) ---------- */
const DMAX = 50000, STEP = 500;
function curve(sel) {
  const n = sel.length, ds = []; for (let d = 1000; d <= DMAX; d += STEP) ds.push(d);
  if (!n) return ds.map(d => ({ d, ha: 0, comps: 0 }));
  const u = sel.map(r => (S.unc && hasUnc() && r.unc ? r.unc : 0)), maxU = Math.max(...u), cell = 1000;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  sel.forEach((p, i) => { const r = DMAX + u[i]; x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r); });
  const W = Math.ceil((x1 - x0) / cell) + 1, H = Math.ceil((y1 - y0) / cell) + 1, m = new Float32Array(W * H).fill(Infinity);
  sel.forEach((p, k) => {
    const r = DMAX + u[k], r2 = r * r;
    const i0 = Math.max(0, Math.floor((p.x - r - x0) / cell)), i1 = Math.min(W - 1, Math.ceil((p.x + r - x0) / cell));
    const j0 = Math.max(0, Math.floor((p.y - r - y0) / cell)), j1 = Math.min(H - 1, Math.ceil((p.y + r - y0) / cell));
    for (let j = j0; j <= j1; j++) { const dy = y0 + (j + .5) * cell - p.y, dy2 = dy * dy; if (dy2 > r2) continue; const row = j * W;
      for (let i = i0; i <= i1; i++) { const dx = x0 + (i + .5) * cell - p.x, q = dx * dx + dy2; if (q <= r2) {
        const v = Math.sqrt(q) - u[k]; if (v < m[row + i]) m[row + i] = v; } } }
  });
  const hist = new Float64Array(DMAX / 100 + 1);
  for (let k = 0; k < m.length; k++) { const v = m[k]; if (v <= DMAX) hist[Math.max(0, Math.ceil(v / 100))]++; }
  for (let k = 1; k < hist.length; k++) hist[k] += hist[k - 1];
  // merged areas: two buffers touch when dist <= 2d + u_i + u_j, i.e. d >= (dist - u_i - u_j) / 2
  const w = pairs(sel, 2 * DMAX + 2 * maxU).map(([i, j, dd]) => [i, j, (dd - u[i] - u[j]) / 2]).filter(e => e[2] <= DMAX).sort((a, b) => a[2] - b[2]);
  const uf = UF(n), joins = []; for (const [i, j, ww] of w) if (uf.union(i, j)) joins.push(ww);
  let jx = 0;
  return ds.map(d => { while (jx < joins.length && joins[jx] <= d) jx++; return { d, ha: hist[d / 100] * cell * cell / 1e4, comps: n - jx }; });
}

/* ---------- map ---------- */
const [W0, S0, E0, N0] = DATA.extent;
const map = L.map("map", { zoomControl: true, preferCanvas: true, zoomSnap: 0.25 }).fitBounds([[S0, W0], [N0, E0]], { padding: [10, 10] });
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
  { attribution: "Tiles © Esri, HERE, Garmin, © OpenStreetMap contributors", maxZoom: 16 }).addTo(map);
L.rectangle([[S0, W0], [N0, E0]], { color: "#5d5b55", weight: 1.5, dashArray: "6 5", fill: false, interactive: false }).addTo(map);

/* A full-view canvas redrawn after each move: buffers drawn opaque then faded as one layer, so overlaps don't darken. */
const CanvasLayer = L.Layer.extend({
  initialize(draw, opacity) { this._draw = draw; this._opacity = opacity; },
  onAdd(m) { this._map = m; const c = this._c = L.DomUtil.create("canvas", "canvas-layer leaflet-zoom-hide");
    c.style.opacity = this._opacity; c.style.position = "absolute"; m.getPanes().overlayPane.appendChild(c);
    m.on("moveend zoomend resize", this.redraw, this); this.redraw(); },
  onRemove(m) { this._c.remove(); m.off("moveend zoomend resize", this.redraw, this); },
  redraw() { if (!this._map) return; const m = this._map, sz = m.getSize(), pad = 0.5;
    const w = Math.round(sz.x * (1 + 2 * pad)), h = Math.round(sz.y * (1 + 2 * pad)), dpr = window.devicePixelRatio || 1;
    const tl = m.containerPointToLayerPoint([-sz.x * pad, -sz.y * pad]).round();
    const c = this._c; c.width = w * dpr; c.height = h * dpr; c.style.width = w + "px"; c.style.height = h + "px";
    L.DomUtil.setPosition(c, tl);
    const ctx = c.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const toPx = (lat, lon) => { const p = m.latLngToLayerPoint([lat, lon]); return [p.x - tl.x, p.y - tl.y]; };
    this._draw(ctx, toPx, m); },
});
const pxRadius = (m, r, metres) => { const a = m.latLngToLayerPoint([r.lat, r.lon]), b = m.latLngToLayerPoint([r.lat + metres / 111320, r.lon]); return Math.abs(a.y - b.y); };

let A = null; // current analysis
const bufLayer = new CanvasLayer((ctx, toPx, m) => {
  if (!A) return;
  const circ = (i, grow) => { const r = A.sel[i], [x, y] = toPx(r.lat, r.lon); ctx.beginPath(); ctx.arc(x, y, pxRadius(m, r, A.rad[i]) + grow, 0, 2 * Math.PI); };
  // outer outline: stroke every circle, then fill every circle over it, leaving only the merged boundary
  ctx.strokeStyle = "#613016"; ctx.lineWidth = 3;
  A.sel.forEach((_, i) => { circ(i, 0); ctx.stroke(); });
  A.sel.forEach((_, i) => { circ(i, -0.5); ctx.fillStyle = A.compOf[i] === S.comp ? "#B9785C" : "#D9A48C"; ctx.fill(); });
}, 0.6);
const ptLayer = new CanvasLayer((ctx, toPx) => {
  if (!A || !S.points) return;
  for (const r of A.sel) { const [x, y] = toPx(r.lat, r.lon);
    ctx.beginPath();
    if (r.sp === "GB") ctx.arc(x, y, 4.5, 0, 2 * Math.PI); else { ctx.moveTo(x, y - 5.5); ctx.lineTo(x + 5, y + 3.5); ctx.lineTo(x - 5, y + 3.5); ctx.closePath(); }
    ctx.fillStyle = r.sp === "GB" ? "#1F7FA6" : "#C9752B"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.fill(); ctx.stroke(); }
}, 1);
bufLayer.addTo(map); ptLayer.addTo(map);

const legend = L.control({ position: "bottomleft" });
legend.onAdd = () => { const d = L.DomUtil.create("div", "map-legend");
  d.innerHTML = `<span class="label">Map</span>
    <div><svg class="sym" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" class="sym-GB"/></svg>Ghost Bat record</div>
    <div><svg class="sym" viewBox="0 0 12 12"><path d="M6 1.2 L11 10.5 L1 10.5 Z" class="sym-PLNB"/></svg>Pilbara Leaf-nosed Bat record</div>
    <div><i class="buf"></i><span id="legBuf">Within 10 km (merged)</span></div>
    <div><i class="ext"></i>PET data extent</div>`; return d; };
legend.addTo(map);

/* hover and click on the map */
const tip = document.getElementById("tip");
function showTip(html, x, y) { tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight; tip.style.left = Math.min(x + 14, innerWidth - w - 8) + "px"; tip.style.top = Math.max(8, y - h - 10) + "px"; }
const hideTip = () => { tip.hidden = true; };
function nearestPoint(e) {
  if (!A || !S.points) return null; let best = null, bd = 8;
  for (const r of A.sel) { const p = map.latLngToContainerPoint([r.lat, r.lon]), d = p.distanceTo(e.containerPoint); if (d < bd) { bd = d; best = r; } }
  return best;
}
const recHtml = r => `<b>${SP[r.sp]}</b><br>${catName(r.cat)} · ${r.d || "undated"}${r.unc ? ` · located to ±${fmt(r.unc / 1000)} km` : ""}${r.ds ? `<br>${esc(r.ds)}` : ""}${r.basis ? `<br>${esc(r.basis.toLowerCase().replace(/_/g, " "))}` : ""}`;
map.on("mousemove", e => { const r = nearestPoint(e); if (r) showTip(recHtml(r), e.originalEvent.clientX, e.originalEvent.clientY); else hideTip(); });
map.on("mouseout", hideTip);
map.on("click", e => {
  if (!A) return;
  const [x, y] = proj(e.latlng.lng, e.latlng.lat);
  const i = A.sel.findIndex((r, k) => Math.hypot(r.x - x, r.y - y) <= A.rad[k]);
  if (i < 0) { S.comp = null; bufLayer.redraw(); return; }
  S.comp = A.compOf[i]; bufLayer.redraw();
  const c = A.comps[S.comp], recs = c.members.map(k => A.sel[k]);
  const bySp = ["GB", "PLNB"].map(sp => [sp, recs.filter(r => r.sp === sp).length]).filter(a => a[1]);
  const byCat = CATS.map(ct => [ct, recs.filter(r => r.cat === ct).length]).filter(a => a[1]);
  const yrs = recs.filter(r => r.d).map(r => r.d.slice(0, 4)).sort(), und = recs.length - yrs.length;
  L.popup({ maxWidth: 280 }).setLatLng(e.latlng).setContent(
    `<span class="label">Merged area ${c.no} of ${A.comps.length}</span>
     <b class="big">${fmt(c.ha)}</b> ha<br>
     ${recs.length} record${recs.length > 1 ? "s" : ""}: ${bySp.map(([sp, n]) => `${SP[sp]}: ${n}`).join(", ")}<br>
     ${byCat.map(([ct, n]) => `${catName(ct)}: ${n}`).join(" · ")}<br>
     ${yrs.length ? `Recorded ${yrs[0]}${yrs[0] !== yrs[yrs.length - 1] ? "–" + yrs[yrs.length - 1] : ""}` : ""}${und ? ` (${und} undated)` : ""}`).openOn(map);
  map.once("popupclose", () => { S.comp = null; bufLayer.redraw(); });
});

/* ---------- charts (plain SVG) ---------- */
const svgEl = (id) => document.getElementById(id);
const dims = el => [el.clientWidth || 300, el.clientHeight || 160];

function timeChart() {
  const el = svgEl("timeSvg"), [w, h] = dims(el), m = { l: 30, r: 8, t: 8, b: 20 };
  const recs = selected("date"), dated = recs.filter(r => r.d);
  const all = DATA.records.filter(r => inSource(r) && r.d), y0 = Math.min(...all.map(r => +r.d.slice(0, 4))), y1 = 2026;
  const binW = y1 - y0 > 60 ? 5 : 1, b0 = Math.floor(y0 / binW) * binW, nb = Math.floor((y1 - b0) / binW) + 1;
  const bins = Array.from({ length: nb }, (_, i) => ({ y: b0 + i * binW, GB: 0, PLNB: 0 }));
  for (const r of dated) bins[Math.floor((+r.d.slice(0, 4) - b0) / binW)][r.sp]++;
  const max = Math.max(1, ...bins.map(b => b.GB + b.PLNB)), iw = w - m.l - m.r, ih = h - m.t - m.b, bw = iw / nb;
  const X = y => m.l + (y - b0) / binW * bw, Y = v => m.t + ih - v / max * ih;
  const fy = S.from ? +S.from.slice(0, 4) : -Infinity, ty = S.to ? +S.to.slice(0, 4) : Infinity;
  const inR = b => b.y + binW - 1 >= fy && b.y <= ty;
  const gap = bw > 6 ? 2 : bw > 3 ? 1 : 0;
  let s = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Records by year, stacked by species">`;
  if (S.from || S.to) { const a = Math.max(m.l, X(Math.max(b0, Math.floor(fy / binW) * binW))), b = Math.min(w - m.r, X(Math.min(y1, ty) + binW)); s += `<rect class="range" x="${a}" y="${m.t}" width="${Math.max(0, b - a)}" height="${ih}"/>`; }
  s += `<g class="grid"><line x1="${m.l}" x2="${w - m.r}" y1="${Y(max)}" y2="${Y(max)}"/></g><text x="${m.l - 4}" y="${Y(max) + 4}" text-anchor="end">${max}</text><text x="${m.l - 4}" y="${Y(0)}" text-anchor="end">0</text>`;
  bins.forEach(b => { const x = X(b.y) + gap / 2, bwid = Math.max(1, bw - gap), cls = inR(b) ? "" : " faded";
    let base = Y(0);
    for (const sp of ["GB", "PLNB"]) if (b[sp]) { const top = Y(b[sp] + (sp === "PLNB" ? b.GB : 0)), hh = base - top - (sp === "PLNB" && b.GB ? 1 : 0);
      s += `<rect class="bar-${sp}${cls}" x="${x}" y="${top}" width="${bwid}" height="${Math.max(0.5, hh)}" rx="${bwid > 6 ? 1.5 : 0}"/>`; base = top; } });
  const step = nb * bw / 6, ticks = []; for (let i = 0; i < nb; i++) { const yv = b0 + i * binW; if (i === 0 || (yv % (binW * Math.max(1, Math.round(step / bw)))) === 0) ticks.push(yv); }
  const tk = []; let last = -1e9; for (const t of ticks) if (X(t) - last > 34) { tk.push(t); last = X(t); }
  tk.forEach(t => { s += `<text x="${X(t) + bw / 2}" y="${h - 4}" text-anchor="middle">${t}</text>`; });
  s += `<rect class="brush hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}"/></svg>`;
  el.innerHTML = s;
  const und = recs.length - dated.length;
  document.querySelector("#cTime .hint").textContent = `drag to set dates${binW > 1 ? " · 5-year bins" : ""}${und ? ` · ${und} undated not shown` : ""}`;
  // hover + brush
  const hit = el.querySelector(".brush"), svg = el.querySelector("svg");
  const yAt = ev => { const p = svg.getBoundingClientRect(), x = (ev.clientX - p.left) * w / p.width; return Math.min(nb - 1, Math.max(0, Math.floor((x - m.l) / bw))); };
  let drag = null;
  hit.addEventListener("pointermove", ev => { const i = yAt(ev), b = bins[i];
    if (drag !== null) { const a = Math.min(drag, i), z = Math.max(drag, i); showTip(`${bins[a].y} – ${bins[z].y + binW - 1}`, ev.clientX, ev.clientY); return; }
    showTip(`<b>${binW > 1 ? `${b.y}–${b.y + binW - 1}` : b.y}</b><br>${SP.GB} ${b.GB}<br>${SP.PLNB} ${b.PLNB}`, ev.clientX, ev.clientY); });
  hit.addEventListener("pointerleave", () => { if (drag === null) hideTip(); });
  hit.addEventListener("pointerdown", ev => { drag = yAt(ev); hit.setPointerCapture(ev.pointerId); });
  hit.addEventListener("pointerup", ev => { if (drag === null) return; const i = yAt(ev), a = Math.min(drag, i), z = Math.max(drag, i); drag = null; hideTip();
    S.from = `${bins[a].y}-01-01`; S.to = `${Math.min(y1, bins[z].y + binW - 1)}-12-31`; S.undated = false; syncControls(); update(); });
}

function catChart() {
  const el = svgEl("catSvg"), [w, h] = dims(el), m = { l: 82, r: 34, t: 4, b: 4 };
  const recs = selected("cat"), n = CATS.map(c => recs.filter(r => r.cat === c).length), max = Math.max(1, ...n);
  const rowH = (h - m.t - m.b) / CATS.length, bh = Math.min(14, rowH - 6), iw = w - m.l - m.r;
  let s = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Records by category">`;
  CATS.forEach((c, i) => { const y = m.t + i * rowH + (rowH - bh) / 2, bw = n[i] / max * iw, on = S.cats.has(c);
    s += `<text x="${m.l - 8}" y="${y + bh / 2 + 4}" text-anchor="end">${catName(c)}</text>`;
    if (n[i]) s += `<rect class="${on ? "cat-on" : "cat-off"}" x="${m.l}" y="${y}" width="${Math.max(2, bw)}" height="${bh}" rx="2"/>`;
    s += `<text x="${m.l + bw + 5}" y="${y + bh / 2 + 4}">${n[i]}</text>`;
    s += `<rect class="hit" data-cat="${c}" x="0" y="${m.t + i * rowH}" width="${w}" height="${rowH}"><title>${catName(c)}: ${n[i]} records${on ? "" : " (not selected)"}. Click to ${on ? "remove" : "add"}.</title></rect>`; });
  el.innerHTML = s + "</svg>";
  el.querySelectorAll(".hit").forEach(r => r.addEventListener("click", () => toggleCat(+r.dataset.cat)));
}

let CURVE = [];
function sensChart() {
  const el = svgEl("sensSvg"), [w, h] = dims(el), m = { l: 54, r: 12, t: 6, b: 18 }, gap = 14;
  const ih = (h - m.t - m.b - gap) / 2, iw = w - m.l - m.r;
  const X = d => m.l + (d - 1000) / (DMAX - 1000) * iw;
  const maxHa = Math.max(1, ...CURVE.map(c => c.ha)), maxC = Math.max(1, ...CURVE.map(c => c.comps));
  const Y1 = v => m.t + ih - v / maxHa * ih, Y2 = v => m.t + ih + gap + ih - v / maxC * ih;
  const mha = v => (v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "k" : Math.round(v));
  let s = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Merged hectares and number of merged areas against buffer distance">`;
  s += `<g class="grid"><line x1="${m.l}" x2="${w - m.r}" y1="${Y1(maxHa)}" y2="${Y1(maxHa)}"/><line x1="${m.l}" x2="${w - m.r}" y1="${Y1(0)}" y2="${Y1(0)}"/>
        <line x1="${m.l}" x2="${w - m.r}" y1="${Y2(maxC)}" y2="${Y2(maxC)}"/><line x1="${m.l}" x2="${w - m.r}" y1="${Y2(0)}" y2="${Y2(0)}"/></g>`;
  s += `<text x="${m.l - 6}" y="${Y1(maxHa) + 4}" text-anchor="end">${mha(maxHa)} ha</text><text x="${m.l - 6}" y="${Y1(0) + 1}" text-anchor="end">0</text>`;
  s += `<text x="${m.l - 6}" y="${Y2(maxC) + 4}" text-anchor="end">${maxC} areas</text><text x="${m.l - 6}" y="${Y2(0) + 1}" text-anchor="end">0</text>`;
  for (const km of [5, 10, 25]) { const x = X(km * 1000), cur = km === S.km;
    s += `<g class="mark${cur ? " cur" : ""}"><line x1="${x}" x2="${x}" y1="${m.t}" y2="${h - m.b}"/><text x="${x}" y="${h - 4}" text-anchor="middle">${km} km</text></g>`; }
  if (CURVE.length) {
    s += `<path class="line" d="${CURVE.map((c, i) => (i ? "L" : "M") + X(c.d).toFixed(1) + " " + Y1(c.ha).toFixed(1)).join("")}"/>`;
    s += `<path class="line" d="${CURVE.map((c, i) => (i ? `H${X(c.d).toFixed(1)}V` : `M${X(c.d).toFixed(1)} `) + Y2(c.comps).toFixed(1)).join("")}"/>`;
    const cur = CURVE.find(c => c.d === S.km * 1000);
    if (cur) s += `<circle class="dot" cx="${X(cur.d)}" cy="${Y1(cur.ha)}" r="4.5"/><circle class="dot" cx="${X(cur.d)}" cy="${Y2(cur.comps)}" r="4.5"/>`;
  }
  s += `<text x="${m.l + 6}" y="${Y1(maxHa) + 14}">hectares within the distance</text>`;
  s += `<text x="${w - m.r}" y="${Y2(maxC) + 14}" text-anchor="end">number of merged areas</text>`;
  s += `<line class="xh" x1="0" x2="0" y1="${m.t}" y2="${h - m.b}" visibility="hidden"/><rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${h - m.t - m.b}"/></svg>`;
  el.innerHTML = s;
  const svg = el.querySelector("svg"), xh = svg.querySelector(".xh"), hit = svg.querySelector(".hit");
  hit.addEventListener("pointermove", ev => { const p = svg.getBoundingClientRect(), x = (ev.clientX - p.left) * w / p.width;
    const d = Math.round((1000 + (x - m.l) / iw * (DMAX - 1000)) / STEP) * STEP, c = CURVE.find(q => q.d === d); if (!c) return;
    xh.setAttribute("x1", X(d)); xh.setAttribute("x2", X(d)); xh.setAttribute("visibility", "visible");
    showTip(`<b>${(d / 1000).toFixed(1)} km</b><br>≈ ${fmt(c.ha)} ha<br>${c.comps} merged area${c.comps === 1 ? "" : "s"}`, ev.clientX, ev.clientY); });
  hit.addEventListener("pointerleave", () => { xh.setAttribute("visibility", "hidden"); hideTip(); });
}

/* ---------- panel ---------- */
function heroAndStats() {
  const unc = S.unc && hasUnc();
  document.getElementById("heroLabel").textContent = `Area within ${S.km} km of a selected record${unc ? " (plus location uncertainty)" : ""}`;
  document.getElementById("legBuf").textContent = `Within ${S.km} km${unc ? " + uncertainty" : ""} (merged)`;
  document.getElementById("heroHa").textContent = A.sel.length ? fmt(A.totalHa) : "0";
  document.getElementById("heroSub").textContent = A.sel.length ? `≈ ${fmt(A.totalHa / 100)} km² · grid estimate (250 m cells)` : "No records match the filters.";
  const ov = A.sumHa ? 1 - A.totalHa / A.sumHa : 0;
  document.getElementById("stats").innerHTML = `
    <div class="stat"><b>${A.sel.length}</b><span>records selected (of ${DATA.records.filter(inSource).length})</span></div>
    <div class="stat"><b>${A.comps.length}</b><span>merged area${A.comps.length === 1 ? "" : "s"}</span></div>
    <div class="stat"><b>${Math.round(ov * 100)}%</b><span title="Share of the summed single buffers that overlaps another buffer">overlap removed</span></div>`;
  const rows = ["GB", "PLNB"].filter(sp => S.sp[sp]).map(sp => {
    const n = A.sel.filter(r => r.sp === sp).length;
    return `<tr><td><svg class="sym" viewBox="0 0 12 12">${sp === "GB" ? '<circle cx="6" cy="6" r="4.5" class="sym-GB"/>' : '<path d="M6 1.2 L11 10.5 L1 10.5 Z" class="sym-PLNB"/>'}</svg>${SP[sp]}</td><td class="n">${n}</td><td class="n">${fmt(A.spHa[sp])}</td></tr>`; });
  const both = S.sp.GB && S.sp.PLNB && A.spHa.GB && A.spHa.PLNB ? A.spHa.GB + A.spHa.PLNB - A.totalHa : null;
  document.getElementById("spTable").innerHTML = `<tr><th>Species</th><th class="n">Records</th><th class="n">Hectares</th></tr>${rows.join("")}` +
    (both !== null ? `<tr><td>Within buffers of both species</td><td></td><td class="n">${fmt(both)}</td></tr>` : "");
  // precision warning
  const ws = A.sel.filter(r => r.unc && r.unc > S.km * 1000).length, gen = A.sel.filter(r => r.unc >= 10000).length;
  const note = document.getElementById("uncNote");
  if (!hasUnc()) { note.className = "note"; note.textContent = "This source has no location uncertainty field: points are treated as exact."; }
  else if (ws && !S.unc) { note.className = "note warn"; note.textContent = `${ws} of ${A.sel.length} selected records are located only to ±10 km or worse, more than the ${S.km} km buffer. The buffer is narrower than the error in where the record is.`; }
  else if (gen) { note.className = "note"; note.textContent = `${gen} of ${A.sel.length} selected records are generalised to 10 km (sensitive species), so each buffer is widened by 10 km.`; }
  else note.textContent = "";
  document.getElementById("uncWrap").classList.toggle("disabled", !hasUnc());
  document.getElementById("uncChk").disabled = !hasUnc();
  document.getElementById("spNote").textContent = S.src === "ala"
    ? "ALA's file is Orange Leaf-nosed Bat Australia-wide. Only its Pilbara records (shown) are the Pilbara Leaf-nosed Bat." : "";
  const und = DATA.records.filter(r => inSource(r) && !r.d).length;
  document.getElementById("undatedN").textContent = `(${und})`;
  document.getElementById("statusMid").textContent = `${S.src === "mock" ? DATA.sources.mock : DATA.sources.ala}`;
}

function dqTable() {
  const all = DATA.records.filter(r => r.src === S.src), ins = all.filter(r => !r.f.includes("outside")), out = all.length - ins.length;
  const cnt = (arr, key) => { const m = new Map(); arr.forEach(r => { const k = key(r) || "(blank)"; m.set(k, (m.get(k) || 0) + 1); }); return [...m].sort((a, b) => b[1] - a[1]); };
  const list = (pairs, n = 4) => pairs.slice(0, n).map(([k, v]) => `${esc(k)} ${v}`).join(" · ") + (pairs.length > n ? " · …" : "");
  const stackM = cnt(ins, r => r.lat + "," + r.lon), stacked = stackM.filter(([, v]) => v > 1);
  const dup = cnt(ins, r => [r.sp, r.lat, r.lon, r.d].join("|")).filter(([, v]) => v > 1).reduce((a, [, v]) => a + v - 1, 0);
  const rows = [
    ["Records in the file", all.length],
    ["Outside the PET data extent (not shown)", out, S.src === "ala" ? list(cnt(all.filter(r => r.f.includes("outside")), r => r.state)) : list(cnt(all.filter(r => r.f.includes("outside")), r => `${r.lat}, ${r.lon}`), 3)],
    ["Inside the extent", ins.length],
    ["Undated", ins.filter(r => r.f.includes("undated")).length],
    ["Placeholder dates before 1800 (treated as undated)", ins.filter(r => r.f.includes("placeholder")).length],
    ["Locations with more than one record", stacked.length, stacked.length ? `up to ${stacked[0][1]} records at one point` : ""],
    ["Exact duplicates (species, place, date)", dup],
  ];
  if (S.src === "ala") {
    const u = cnt(ins, r => (r.unc ? "±" + fmt(r.unc / 1000) + " km" : "no value"));
    rows.push(["Location precision", "", list(u) + (ins.some(r => r.f.includes("generalised")) ? ". PLNB records: \"Generalised to 10km by WA DEC\"" : "")]);
    rows.push(["Basis of record", "", list(cnt(ins, r => r.basis.toLowerCase().replace(/_/g, " ")))]);
    rows.push(["Verification status", "", list(cnt(ins, r => r.ver))]);
    rows.push(["Largest datasets", "", list(cnt(ins, r => r.ds), 3)]);
  } else {
    rows.push(["Location precision", "", "No field in this file: treated as exact"]);
  }
  rows.push(["Categories", "", DATA.local ? "As given in your file" : "Random test values: not real"]);
  document.getElementById("dqTable").innerHTML = rows.map(([k, v, sub]) => `<tr><td>${k}${sub ? `<span class="sub">${sub}</span>` : ""}</td><td class="n">${v === "" ? "" : fmt(v)}</td></tr>`).join("");
}

function recTable() {
  const rows = A.sel.slice().sort((a, b) => (b.d || "").localeCompare(a.d || "")).slice(0, 500);
  document.getElementById("recTable").innerHTML = `<tr><th>Species</th><th>Cat</th><th>Date</th><th>Lat</th><th>Lon</th></tr>` +
    rows.map(r => `<tr><td>${r.sp}</td><td>${r.cat || "–"}</td><td>${r.d || "undated"}</td><td>${r.lat.toFixed(3)}</td><td>${r.lon.toFixed(3)}</td></tr>`).join("") +
    (A.sel.length > 500 ? `<tr><td colspan="5">… first 500 of ${A.sel.length}</td></tr>` : "");
}

/* ---------- controls ---------- */
const catChips = document.getElementById("catChips");
catChips.innerHTML = CATS.map(c => `<button type="button" class="chip on" data-cat="${c}" aria-pressed="true">${catName(c)}</button>`).join("");
function toggleCat(c) { S.cats.has(c) ? S.cats.delete(c) : S.cats.add(c); syncControls(); update(); }
catChips.addEventListener("click", e => { const b = e.target.closest("[data-cat]"); if (b) toggleCat(+b.dataset.cat); });
document.getElementById("catAll").onclick = () => { CATS.forEach(c => S.cats.add(c)); syncControls(); update(); };
document.getElementById("catNone").onclick = () => { S.cats.clear(); syncControls(); update(); };
document.getElementById("spChips").addEventListener("click", e => { const b = e.target.closest("[data-sp]"); if (!b) return; S.sp[b.dataset.sp] = !S.sp[b.dataset.sp]; syncControls(); update(); });
document.getElementById("bufferSegs").addEventListener("click", e => { const b = e.target.closest("[data-km]"); if (!b) return; S.km = +b.dataset.km; syncControls(); update(false); });
document.querySelector(".source").addEventListener("click", e => { const b = e.target.closest("[data-src]"); if (!b) return; S.src = b.dataset.src; S.comp = null; map.closePopup(); syncControls(); update(); });
document.getElementById("uncChk").onchange = e => { S.unc = e.target.checked; update(); };
document.getElementById("undatedChk").onchange = e => { S.undated = e.target.checked; update(); };
document.getElementById("ptsChk").onchange = e => { S.points = e.target.checked; ptLayer.redraw(); };
document.getElementById("dFrom").onchange = e => { S.from = e.target.value; syncControls(); update(); };
document.getElementById("dTo").onchange = e => { S.to = e.target.value; syncControls(); update(); };
document.getElementById("datePresets").addEventListener("click", e => { const b = e.target.closest("[data-yrs]"); if (!b) return;
  const y = +b.dataset.yrs, t = new Date();
  if (!y) { S.from = ""; S.to = ""; S.undated = true; }
  else { const f = new Date(t); f.setFullYear(t.getFullYear() - y); S.from = f.toISOString().slice(0, 10); S.to = t.toISOString().slice(0, 10); S.undated = false; }
  syncControls(); update(); });

function syncControls() {
  document.querySelectorAll(".source .seg").forEach(b => { const on = b.dataset.src === S.src; b.classList.toggle("active", on); b.setAttribute("aria-checked", on);
    b.disabled = !DATA.records.some(r => r.src === b.dataset.src && !r.f.includes("outside")); b.title = b.disabled ? "No records of this kind loaded" : ""; });
  document.querySelectorAll("#bufferSegs .seg").forEach(b => b.classList.toggle("active", +b.dataset.km === S.km));
  document.querySelectorAll("#spChips .chip").forEach(b => { b.classList.toggle("on", S.sp[b.dataset.sp]); b.setAttribute("aria-pressed", S.sp[b.dataset.sp]); });
  document.querySelectorAll("#catChips .chip").forEach(b => { const on = S.cats.has(+b.dataset.cat); b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
  document.getElementById("dFrom").value = S.from; document.getElementById("dTo").value = S.to;
  document.getElementById("undatedChk").checked = S.undated;
  const t = new Date(), presetOf = y => { if (!y) return !S.from && !S.to; const f = new Date(t); f.setFullYear(t.getFullYear() - y); return S.from === f.toISOString().slice(0, 10) && S.to === t.toISOString().slice(0, 10); };
  document.querySelectorAll("#datePresets .seg").forEach(b => b.classList.toggle("active", presetOf(+b.dataset.yrs)));
}

/* ---------- update ---------- */
let pending = null, curveKey = "";
function update(recurve = true) {
  clearTimeout(pending);
  pending = setTimeout(() => {
    const sel = selected();
    A = analyse(sel);
    const key = [S.src, S.unc, sel.map(r => r.id).join(",")].join("|");
    if (recurve || key !== curveKey) { CURVE = curve(sel); curveKey = key; }
    heroAndStats(); dqTable(); recTable();
    timeChart(); catChart(); sensChart();
    bufLayer.redraw(); ptLayer.redraw();
  }, 30);
}
window.addEventListener("resize", () => { clearTimeout(window._rs); window._rs = setTimeout(() => { timeChart(); catChart(); sensChart(); }, 120); });
syncControls(); update();
