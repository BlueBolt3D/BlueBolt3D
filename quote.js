// Blue Bolt 3D — instant quote UI
// Reads STL/STEP files in the browser, measures them, prices them with
// quote-engine.js, shows a 3D preview, and sends accepted orders to Formspree.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const Q = window.BBQuote;
const FORMSPREE = 'https://formspree.io/f/mkoazeqn';
const OCCT_BASE = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';
const $ = (sel, el = document) => el.querySelector(sel);
const money = (x) => '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const state = { parts: [], quoteId: newQuoteId(), lastQuote: null };
let nextId = 1;

function newQuoteId() {
  const d = new Date();
  const ymd = d.toISOString().slice(2, 10).replace(/-/g, '');
  return `BB-${ymd}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

/* ---------------- file reading ---------------- */

let occtPromise = null;
function loadOcct() {
  if (!occtPromise) {
    occtPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = OCCT_BASE + 'occt-import-js.js';
      s.onload = () => window.occtimportjs({ locateFile: (f) => OCCT_BASE + f }).then(resolve, reject);
      s.onerror = () => reject(new Error('Could not load the STEP reader.'));
      document.head.appendChild(s);
    });
  }
  return occtPromise;
}

async function readModel(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const buf = await file.arrayBuffer();
  if (ext === 'stl') return Q.parseSTL(buf);
  if (ext === 'step' || ext === 'stp') {
    const occt = await loadOcct();
    const res = occt.ReadStepFile(new Uint8Array(buf), null);
    if (!res.success || !res.meshes.length) throw new Error('Could not read this STEP file.');
    const pieces = res.meshes.map((m) => Q.deindex(m.attributes.position.array, m.index && m.index.array));
    const out = new Float32Array(pieces.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of pieces) { out.set(p, o); o += p.length; }
    return out;
  }
  throw new Error('Instant quotes work with STL and STEP files. Use "Request a custom quote" for other files.');
}

/* ---------------- 3D preview ---------------- */

function makePreview(canvas, tris) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(tris, 3));
  geo.computeVertexNormals();
  geo.center();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x0091da, metalness: 0.1, roughness: 0.55 }));
  scene.add(mesh);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.6));
  const dl = new THREE.DirectionalLight(0xffffff, 1.4); dl.position.set(1, 2, 3); scene.add(dl);
  geo.computeBoundingSphere();
  const r = geo.boundingSphere.radius || 1;
  const camera = new THREE.PerspectiveCamera(35, 1, r / 100, r * 100);
  camera.position.set(r * 1.6, r * 1.2, r * 2.4);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.enablePan = false;
  const render = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    renderer.render(scene, camera);
  };
  controls.addEventListener('change', render);
  new ResizeObserver(render).observe(canvas);
  render();
  return () => { renderer.dispose(); geo.dispose(); };
}

/* ---------------- parts list ---------------- */

function materialOptions(sel) {
  return Object.entries(Q.MATERIALS).map(([k, m]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${m.label}</option>`).join('');
}
function fillOptions(sel) {
  return Object.entries(Q.FILLS).map(([k, label]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${label}</option>`).join('');
}

function scaledGeometry(p) {
  const s = p.units === 'in' ? 25.4 : 1;
  return {
    volumeMm3: p.raw.volumeMm3 * s ** 3,
    areaMm2: p.raw.areaMm2 * s ** 2,
    sizeMm: p.raw.sizeMm.map((x) => x * s),
  };
}

async function addFiles(files) {
  for (const file of files) {
    const p = { id: nextId++, file, name: file.name, qty: 1, material: 'PLA', fill: 'hollow', color: '', units: 'mm', status: 'reading' };
    state.parts.push(p);
    const card = document.createElement('div');
    card.className = 'part-card';
    card.id = 'part-' + p.id;
    card.innerHTML = `
      <canvas class="part-preview" aria-label="3D preview of ${escapeHtml(p.name)}"></canvas>
      <div class="part-body">
        <div class="part-head">
          <strong class="part-name">${escapeHtml(p.name)}</strong>
          <button type="button" class="btn-remove" data-act="remove">Remove</button>
        </div>
        <div class="part-meta">Reading file…</div>
        <div class="part-options">
          <label>Quantity<input type="number" min="1" value="1" data-field="qty"></label>
          <label>Material<select data-field="material">${materialOptions(p.material)}</select></label>
          <label class="span-2">Print style<select data-field="fill">${fillOptions(p.fill)}</select></label>
          <label>Color<input type="text" placeholder="e.g. white, clear, black" data-field="color"></label>
          <label>File units<select data-field="units"><option value="mm">Millimeters</option><option value="in">Inches</option></select></label>
        </div>
        <div class="part-price"></div>
      </div>`;
    $('#quote-parts').appendChild(card);
    card.addEventListener('input', (e) => onPartChange(p, e));
    card.addEventListener('change', (e) => onPartChange(p, e));
    $('[data-act="remove"]', card).addEventListener('click', () => removePart(p));
    try {
      const tris = await readModel(file);
      p.raw = Q.measureTriangles(tris);
      p.status = 'ok';
      p.dispose = makePreview($('canvas', card), tris);
    } catch (err) {
      p.status = 'error';
      p.error = err.message || String(err);
      $('canvas', card).remove();
    }
    refresh();
  }
}

function onPartChange(p, e) {
  const f = e.target.dataset.field;
  if (!f) return;
  p[f] = f === 'qty' ? Math.max(1, parseInt(e.target.value || '1', 10)) : e.target.value;
  refresh();
}

function removePart(p) {
  if (p.dispose) p.dispose();
  state.parts = state.parts.filter((x) => x !== p);
  $('#part-' + p.id).remove();
  refresh();
}

/* ---------------- totals ---------------- */

function refresh() {
  const ok = state.parts.filter((p) => p.status === 'ok');
  for (const p of state.parts) {
    const card = $('#part-' + p.id);
    const meta = $('.part-meta', card);
    if (p.status === 'reading') { meta.textContent = 'Reading file…'; continue; }
    if (p.status === 'error') { meta.innerHTML = `<span class="warn">${escapeHtml(p.error)}</span>`; continue; }
    const g = scaledGeometry(p);
    const tiny = Math.max(...g.sizeMm) < 5, huge = Math.max(...g.sizeMm) > 2000;
    meta.innerHTML = `${g.sizeMm.map((x) => x.toFixed(0)).join(' × ')} mm` +
      (tiny ? ' <span class="warn">— looks very small; is this file in inches?</span>' : '') +
      (huge ? ' <span class="warn">— looks very large; check the file units.</span>' : '');
  }
  const summary = $('#quote-summary');
  if (!ok.length) { summary.hidden = true; state.lastQuote = null; return; }

  const q = Q.quote(ok.map((p) => ({ name: p.name, geometry: scaledGeometry(p), material: p.material, fill: p.fill, qty: p.qty })));
  state.lastQuote = q;
  ok.forEach((p, i) => {
    const L = q.lines[i];
    $('#part-' + p.id + ' .part-price').innerHTML =
      `<span>${money(L.unitPrice)} each × ${L.qty}</span><strong>${money(L.total)}</strong>` +
      (L.fits ? '' : '<div class="warn">Bigger than our print bed — we\'ll confirm options by email.</div>');
  });
  summary.hidden = false;
  $('#q-id').textContent = state.quoteId;
  $('#q-parts').textContent = money(q.subtotal);
  $('#q-setup').innerHTML = q.setupWaived ? '<span class="free">Waived</span>' : money(q.setup);
  $('#q-setup-note').textContent = q.setupWaived
    ? 'Prototypes — no setup fee.'
    : `$${Q.PRICING.setupFeePerModel} per model ordered in quantities of ${Q.PRICING.setupWaivedMaxQty + 1}+.`;
  $('#q-ship').innerHTML = q.shipping ? money(q.shipping) : '<span class="free">Included</span>';
  $('#q-total').textContent = money(q.total);
  $('#q-date').textContent = new Date(q.estShipDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  $('#q-notes').innerHTML = q.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
}

/* ---------------- quote text for emails ---------------- */

function quoteText() {
  const q = state.lastQuote;
  const ok = state.parts.filter((p) => p.status === 'ok');
  const lines = q.lines.map((L, i) => {
    const p = ok[i];
    return `- ${L.name}: ${L.qty} × ${money(L.unitPrice)} = ${money(L.total)} | ${Q.MATERIALS[p.material].label}, ${p.fill}, color: ${p.color || 'any'} | est ${L.gramsEach} g & ${L.hoursEach} h each` + (L.fits ? '' : ' | TOO BIG FOR BED');
  });
  return [
    `Quote ${state.quoteId}`,
    ...lines,
    `Parts: ${money(q.subtotal)}`,
    `Setup: ${q.setupWaived ? "none (prototypes)" : money(q.setup)}`,
    `Ground shipping: ${q.shipping ? money(q.shipping) : 'included'}`,
    `TOTAL: ${money(q.total)}`,
    `Estimated ship date: ${q.estShipDate}`,
    q.needsReview ? 'NEEDS REVIEW: ' + q.notes.join(' ') : '',
  ].filter(Boolean).join('\n');
}

function quoteJson() {
  const ok = state.parts.filter((p) => p.status === 'ok');
  return JSON.stringify({
    quoteId: state.quoteId,
    created: new Date().toISOString(),
    ...state.lastQuote,
    lines: state.lastQuote.lines.map((L, i) => ({ ...L, color: ok[i].color, units: ok[i].units })),
  });
}

/* ---------------- uploads + submit ---------------- */

async function uploadFiles(parts, statusEl) {
  const links = [];
  if (!window.uploadcare) return links;
  for (const [i, p] of parts.entries()) {
    statusEl.textContent = `Uploading files (${i + 1} of ${parts.length})…`;
    try {
      const info = await window.uploadcare.fileFrom('object', p.file).promise();
      links.push(`${p.name}: ${info.cdnUrl}`);
    } catch (e) {
      links.push(`${p.name}: UPLOAD FAILED — ask the client to email it`);
    }
  }
  return links;
}

async function submitForm(form, type) {
  const status = $('.form-status', form);
  const btn = $('button[type="submit"]', form);
  btn.disabled = true;
  try {
    const data = new FormData(form);
    const parts = state.parts.filter((p) => p.status === 'ok' || type === 'custom');
    const quoteParts = state.parts.filter((p) => p.status === 'ok');
    data.set('request_type', type);
    data.set('quote_id', state.quoteId);
    if (type !== 'custom' && state.lastQuote) {
      data.set('quote_total', money(state.lastQuote.total));
      data.set('quote_summary', quoteText());
      data.set('quote_json', quoteJson());
    }
    const company = data.get('company') || '';
    const labels = { order: 'NEW ORDER', email_quote: 'Quote request', custom: 'Custom quote request' };
    data.set('_subject', `${labels[type]} ${state.quoteId}` +
      (state.lastQuote && type !== 'custom' ? ` — ${money(state.lastQuote.total)}` : '') +
      (company ? ` — ${company}` : ''));
    if (type !== 'email_quote') {
      const links = await uploadFiles(type === 'custom' ? parts : quoteParts, status);
      const extra = data.get('model_file_link[]');
      data.set('file_links', links.join('\n') + (extra ? '\n' + extra : ''));
    } else {
      data.set('file_names', quoteParts.map((p) => p.name).join(', '));
    }
    status.textContent = 'Sending…';
    const res = await fetch(FORMSPREE, { method: 'POST', body: data, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('send failed');
    form.hidden = true;
    const done = $('#quote-done');
    done.hidden = false;
    done.innerHTML = {
      order: `<h3>Order received — thank you!</h3><p>Your quote number is <strong>${state.quoteId}</strong>. We'll check your files and email your invoice within one business day. Nothing is charged until you get it. Pay by direct deposit (ACH) or check.</p>`,
      email_quote: `<h3>Got it!</h3><p>We'll email quote <strong>${state.quoteId}</strong> to you shortly. When you're ready, reply to that email or come back and click "Accept quote".</p>`,
      custom: `<h3>Request received!</h3><p>We'll review your files and email a quote within one business day. Reference: <strong>${state.quoteId}</strong>.</p>`,
    }[type];
    done.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    status.innerHTML = 'Something went wrong sending this. Please email us at <a class="text-link" href="mailto:bluebolt3d@gmail.com">bluebolt3d@gmail.com</a> and mention quote ' + state.quoteId + '.';
    btn.disabled = false;
  }
}

/* ---------------- wiring ---------------- */

function show(id) {
  for (const f of ['#order-form', '#email-quote-form', '#custom-form']) $(f).hidden = f !== id;
  $(id).scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function init() {
  const drop = $('#dropzone');
  const input = $('#file-input');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

  $('#btn-accept').addEventListener('click', () => show('#order-form'));
  $('#btn-email-quote').addEventListener('click', () => show('#email-quote-form'));
  $('#btn-print').addEventListener('click', () => window.print());
  document.querySelectorAll('.btn-custom').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); show('#custom-form'); }));

  $('#order-form').addEventListener('submit', (e) => { e.preventDefault(); submitForm(e.target, 'order'); });
  $('#email-quote-form').addEventListener('submit', (e) => { e.preventDefault(); submitForm(e.target, 'email_quote'); });
  $('#custom-form').addEventListener('submit', (e) => { e.preventDefault(); submitForm(e.target, 'custom'); });

  const same = $('#same-address');
  same.addEventListener('change', () => {
    $('#billing-container').hidden = same.checked;
    $('#billing-container').querySelectorAll('input').forEach((i) => { i.required = !same.checked && i.name !== 'billing_company'; });
  });
}

init();
