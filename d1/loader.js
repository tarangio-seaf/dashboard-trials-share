/* D1 loader: reads the user's own CSV files in the browser and builds window.BAT_DATA for app.js.
   Nothing is uploaded: files are read with FileReader and stay on this computer.
   If data/bats.js is present (local build by tools/build_data.py) it is used directly, unless the URL has ?load.
   The parsing below mirrors tools/build_data.py; tools/check_loader.mjs checks they agree. */
"use strict";

(function (root) {
  // PET data extent: bounding box of the MCA Level 1 grid (mca_l1.gpkg, 19 Nov 2026 delivery). W, S, E, N
  const EXTENT = [115.0229, -23.5987, 121.4047, -19.5840];
  const MAX_MB = 50;

  /* ---------- CSV (RFC 4180: quotes, doubled quotes, newlines inside quotes) ---------- */
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(f); rows.push(row); row = []; f = "";
      } else f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(v => v.trim() !== ""));
  }

  /* ---------- field guesses (the user can change them before continuing) ---------- */
  const FIELDS = [
    ["lat", "Latitude", true, [/^decimallatitude$/i, /^lat(itude)?$/i, /^y$/i]],
    ["lon", "Longitude", true, [/^decimallongitude$/i, /^lon(g|gitude)?$/i, /^x$/i]],
    ["sp", "Species", true, [/^species$/i, /^spec\w*ies$/i, /^vernacularname$/i, /^scientificname$/i, /species|taxon/i, /\bbat\b|animal|common\s*name/i]],
    ["d", "Date", false, [/^eventdate$/i, /^date$/i, /date/i, /^(when|seen|observed|recorded|year)$/i]],
    ["cat", "Category", false, [/categ/i, /^cat$/i]],
    ["unc", "Location uncertainty (m)", false, [/^coordinateuncertaintyinmeters$/i, /uncertain/i]],
  ];
  // Extra ALA (Darwin Core) columns used by the data quality panel when present
  const EXTRA = { basis: "basisOfRecord", ver: "identificationVerificationStatus", ds: "datasetName", state: "stateProvince", gen: "dataGeneralizations" };

  function guess(header) {
    const m = {};
    for (const [key, , , pats] of FIELDS) {
      m[key] = -1;
      for (const p of pats) { const i = header.findIndex(h => p.test(h.trim())); if (i >= 0) { m[key] = i; break; } }
    }
    return m;
  }
  const isALA = header => header.some(h => /^decimalLatitude$/i.test(h.trim()));

  /* ---------- value parsing (same rules as build_data.py) ---------- */
  function speciesOf(text) {
    const t = (text || "").toLowerCase();
    if (/macroderma|ghost\s*bat|(^|[^a-z])gb$/.test(t)) return "GB";
    if (/rhinon[iy]cteris|leaf[-\s]?nosed|(^|[^a-z])plnb$/.test(t)) return "PLNB";
    return null;
  }
  const catOf = v => { const m = /^\s*cat\s*(\d)/i.exec(v || ""); return m ? +m[1] : 0; };
  function isoDate(v) {
    v = (v || "").trim();
    if (!v) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
    if (!m) return null;
    const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
    if (d.getUTCDate() !== +m[1] || d.getUTCMonth() !== +m[2] - 1) return null;
    return d.toISOString().slice(0, 10);
  }
  const inside = (lon, lat) => EXTENT[0] <= lon && lon <= EXTENT[2] && EXTENT[1] <= lat && lat <= EXTENT[3];
  const round5 = x => Math.round(x * 1e5) / 1e5;

  /* One parsed file -> records. map: field -> column index; spFallback: species for the whole file when there is no species column */
  function toRecords(file) {
    const { header, rows, map, ala, spFallback } = file;
    const col = name => header.findIndex(h => h.trim() === name);
    const ex = Object.fromEntries(Object.entries(EXTRA).map(([k, n]) => [k, ala ? col(n) : -1]));
    const get = (r, i) => (i >= 0 && i < r.length ? r[i] : "");
    const out = [], skipped = { coords: 0, species: 0 };
    for (const r of rows) {
      const lat = parseFloat(get(r, map.lat)), lon = parseFloat(get(r, map.lon));
      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped.coords++; continue; }
      const sp = map.sp >= 0 ? speciesOf(get(r, map.sp)) || spFallback : spFallback;
      if (!sp) { skipped.species++; continue; }
      let d = isoDate(get(r, map.d));
      const flags = [];
      if (!inside(lon, lat)) flags.push("outside");
      if (d && +d.slice(0, 4) < 1800) { flags.push("placeholder"); d = null; }  // e.g. 1770-01-01, an ALA placeholder
      else if (!d) flags.push("undated");
      if (get(r, ex.gen).trim()) flags.push("generalised");
      const u = parseFloat(get(r, map.unc));
      out.push({ src: ala ? "ala" : "mock", sp, lat: round5(lat), lon: round5(lon), cat: map.cat >= 0 ? catOf(get(r, map.cat)) : 0, d,
        unc: isFinite(u) ? u : null, basis: get(r, ex.basis), ver: get(r, ex.ver), ds: get(r, ex.ds), state: get(r, ex.state), f: flags });
    }
    return { records: out, skipped };
  }

  function readFile(name, text) {
    const all = parseCSV(text);
    if (all.length < 2) return { name, error: "No rows found. Is this a CSV file with a header row?" };
    const header = all[0].map(h => h.trim());
    return { name, header, rows: all.slice(1), map: guess(header), ala: isALA(header), spFallback: speciesOf(name.replace(/\.csv$/i, "")) };
  }

  function build(files) {
    const records = [], src = { mock: [], ala: [] };
    for (const f of files) { const r = toRecords(f); records.push(...r.records); src[f.ala ? "ala" : "mock"].push(f.name); }
    return { built: new Date().toISOString().slice(0, 10), extent: EXTENT, local: true,
      sources: { mock: src.mock.join(", ") + " (your file, read in this browser)", ala: src.ala.join(", ") + " (your file, read in this browser)" }, records };
  }

  const API = { parseCSV, readFile, toRecords, build, speciesOf, catOf, isoDate, FIELDS, EXTENT };
  root.D1Loader = API;
  if (typeof document === "undefined") return;  // node (tools/check_loader.mjs)

  /* ---------- page ---------- */
  const forceLoad = /[?&]load\b/.test(location.search);
  const start = () => { const s = document.createElement("script"); s.src = "app.js"; document.body.appendChild(s); };
  document.addEventListener("DOMContentLoaded", () => {
    if (root.BAT_DATA && !forceLoad) { start(); return; }
    delete root.BAT_DATA;
    showLoader();
  });

  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let FILES = [];

  function showLoader() {
    const el = document.createElement("div");
    el.id = "loader"; el.className = "loader";
    el.innerHTML = `
      <div class="loader-card">
        <span class="eyebrow">D1 · Dashboard trial · Pilbara</span>
        <h2>Add your bat records</h2>
        <p>Your files stay on this computer. They are not uploaded or saved anywhere.</p>
        <label class="drop" id="drop" tabindex="0">
          <input type="file" id="fileIn" accept=".csv,text/csv" multiple>
          <span class="drop-main">Drop your spreadsheet (CSV) here</span>
          <span class="drop-sub">or <u>choose files</u> · you can add more than one</span>
        </label>
        <div class="needs">
          <div><span class="label">Each row needs</span>
            <ul><li><b>Where</b>: latitude and longitude in decimal degrees, e.g. <code>-21.45</code> and <code>117.82</code></li>
                <li><b>Which bat</b>: Ghost Bat or Pilbara Leaf-nosed Bat</li></ul></div>
          <div><span class="label">Used if present</span>
            <ul><li><b>Date</b>, e.g. <code>15/03/2024</code></li>
                <li><b>Category</b>, e.g. <code>Cat 2</code></li></ul></div>
        </div>
        <div class="help-row"><button type="button" class="link" id="tplBtn">Download a template</button>
          <details class="help">
            <summary>More detail</summary>
            <ul>
              <li><b>Coordinates</b>: latitude and longitude in decimal degrees on GDA2020, GDA94 or WGS84 (they differ by under 2 m, which doesn't matter for km buffers). Latitudes in the Pilbara are negative. Eastings and northings (MGA zones 50 and 51) aren't accepted yet: convert them first.</li>
              <li><b>Dates</b>: <code>dd/mm/yyyy</code> or <code>yyyy-mm-dd</code>. Records without a date are kept and can be included or left out on the map.</li>
              <li><b>Categories</b>: <code>Cat 1</code> to <code>Cat 5</code>. Anything else counts as "no category".</li>
              <li><b>Column names</b> don't matter: common names are recognised, and you can pick the columns if not.</li>
              <li><b>Atlas of Living Australia</b> downloads work as they are.</li>
              <li><b>From Excel</b>: <i>File → Save As → CSV (Comma delimited)</i>.</li>
            </ul>
          </details>
        </div>
        <div id="fileList"></div>
        <div class="loader-foot">
          <span class="ready" id="loadMsg"></span>
          <button type="button" class="seg active" id="goBtn" disabled>Show map</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    const input = el.querySelector("#fileIn"), drop = el.querySelector("#drop");
    input.onchange = () => { const picked = [...input.files]; input.value = ""; addFiles(picked); };
    drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("over"); addFiles([...e.dataTransfer.files]); });
    el.querySelector("#goBtn").onclick = go;
    el.querySelector("#tplBtn").onclick = downloadTemplate;
  }

  // A template made in the browser: column names and two made-up example rows, no data.
  function downloadTemplate() {
    const csv = ["latitude,longitude,species,date,category",
      "-21.45,117.82,Ghost Bat,15/03/2024,Cat 2",
      "-22.10,118.60,Pilbara Leaf-nosed Bat,02/11/2023,", ""].join(String.fromCharCode(13, 10));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "bat_records_template.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // Common coordinate mistakes, explained in plain words. Looks at up to 500 rows of the chosen columns.
  function coordProblem(f) {
    const pts = [];
    for (const r of f.rows.slice(0, 500)) {
      const y = parseFloat(r[f.map.lat]), x = parseFloat(r[f.map.lon]);
      if (isFinite(y) && isFinite(x)) pts.push([y, x]);
    }
    if (!pts.length) return "The location columns don't contain numbers. Please check the latitude and longitude columns below.";
    const most = test => pts.filter(test).length > pts.length / 2;
    if (most(([y, x]) => Math.abs(y) > 1000 || Math.abs(x) > 1000))
      return "These look like eastings and northings (in metres), not latitude and longitude. Please convert them to latitude and longitude in decimal degrees first.";
    if (most(([y, x]) => x >= -45 && x <= -10 && y >= 100 && y <= 160))
      return "Latitude and longitude look swapped. Please pick them the other way round below.";
    if (most(([y, x]) => y >= 10 && y <= 45 && x >= 100 && x <= 160))
      return "The latitudes are positive, but in Australia they should be negative (south of the equator). Please add a minus sign to the latitudes in your file.";
    return null;
  }

  async function addFiles(list) {
    for (const file of list) {
      FILES = FILES.filter(f => f.name !== file.name);
      if (!/\.csv$/i.test(file.name)) { FILES.push({ name: file.name, error: /\.xlsx?$/i.test(file.name) ? "This is an Excel file. In Excel, use File → Save As → CSV, then add the CSV." : "This isn't a CSV file." }); continue; }
      if (file.size > MAX_MB * 1e6) { FILES.push({ name: file.name, error: `This file is too large (over ${MAX_MB} MB).` }); continue; }
      FILES.push(readFile(file.name, await file.text()));
    }
    renderList();
  }

  // Plain questions for the column picker
  const ASK = { lat: "Which column has the latitude?", lon: "Which column has the longitude?", sp: "Which column says which bat it is?",
    d: "Which column has the date? (optional)", cat: "Which column has the category? (optional)", unc: "Which column has the location accuracy, in metres? (optional)" };
  const n0 = n => n.toLocaleString("en-AU");
  const plural = (n, w) => `${n0(n)} ${w}${n === 1 ? "" : "s"}`;

  function status(f) {
    if (f.error) return { bad: true, msg: f.error };
    if (f.map.lat < 0 || f.map.lon < 0) {
      const metres = f.header.some((h, i) => /east|north|mga|utm/i.test(h) && f.rows.slice(0, 50).some(r => Math.abs(parseFloat(r[i])) > 1000));
      if (metres)
        return { bad: true, msg: "This file seems to use eastings and northings (in metres), not latitude and longitude. Please convert them to latitude and longitude in decimal degrees first, or pick the latitude and longitude columns below if the file has them." };
      return { bad: true, msg: "We couldn't find where each record is. Please pick the latitude and longitude columns below." };
    }
    const cp = coordProblem(f);
    if (cp) return { bad: true, msg: cp };
    const { records, skipped } = toRecords(f);
    if (!records.length) return { bad: true, msg: "We couldn't tell which bat each record is. Please pick the column that names the species below." };
    const pil = records.filter(r => !r.f.includes("outside")), n = { GB: 0, PLNB: 0 };
    pil.forEach(r => n[r.sp]++);
    if (!pil.length) return { bad: true, msg: `None of the ${plural(records.length, "record")} are in the Pilbara, so there is nothing to map.` };
    const what = [n.GB && `${n0(n.GB)} Ghost Bat`, n.PLNB && `${n0(n.PLNB)} Pilbara Leaf-nosed Bat`].filter(Boolean).join(" and ");
    const out = records.length - pil.length + skipped.coords + skipped.species;
    return { bad: false, n: pil.length, msg: `${what} record${pil.length === 1 ? "" : "s"} in the Pilbara`,
      sub: out ? `${n0(out)} other row${out === 1 ? "" : "s"} (outside the Pilbara, other species or no location) left out` : "" };
  }

  function renderList() {
    const box = document.getElementById("fileList");
    let total = 0;
    box.innerHTML = FILES.map((f, fi) => {
      const st = status(f);
      if (!st.bad) total += st.n;
      const open = !f.error && (st.bad || f.open);
      const sel = ([key]) => `<label>${ASK[key]}<select data-f="${fi}" data-k="${key}">
          <option value="-1">${["lat", "lon", "sp"].includes(key) ? "choose…" : "(none)"}</option>${f.header.map((h, i) => `<option value="${i}"${f.map[key] === i ? " selected" : ""}>${esc(h || "(blank column " + (i + 1) + ")")}</option>`).join("")}
        </select></label>`;
      return `<div class="file${st.bad ? " err" : ""}">
        <div class="file-head"><span class="mark" aria-hidden="true">${st.bad ? "!" : "✓"}</span><b>${esc(f.name)}</b>
          <button type="button" class="link" data-rm="${fi}">remove</button></div>
        <div class="file-msg">${esc(st.msg)}${st.sub ? `<span class="file-sub">${esc(st.sub)}</span>` : ""}</div>
        ${f.error ? "" : open ? `<div class="cols">${FIELDS.filter(([, , req]) => req || !st.bad).map(sel).join("")}</div>${st.bad ? "" : `<button type="button" class="link small" data-tog="${fi}">hide columns</button>`}`
          : `<button type="button" class="link small" data-tog="${fi}">check columns</button>`}
      </div>`;
    }).join("");
    box.querySelectorAll("select").forEach(s => s.onchange = () => { const f = FILES[+s.dataset.f]; f.map[s.dataset.k] = +s.value; f.open = true; renderList(); });
    box.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { FILES.splice(+b.dataset.rm, 1); renderList(); });
    box.querySelectorAll("[data-tog]").forEach(b => b.onclick = () => { const f = FILES[+b.dataset.tog]; f.open = !f.open; renderList(); });
    document.getElementById("goBtn").disabled = !total;
    document.getElementById("loadMsg").textContent = total ? `${plural(total, "record")} ready to map` : "";
  }

  function go() {
    root.BAT_DATA = build(FILES.filter(f => !status(f).bad));
    document.getElementById("loader").remove();
    start();
  }
})(typeof window !== "undefined" ? window : globalThis);
