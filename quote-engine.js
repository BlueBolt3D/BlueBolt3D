/*
 * Blue Bolt 3D — instant quote engine
 * ------------------------------------
 * One place for every pricing number. Edit PRICING below to change rates;
 * the website and the order emails both read from here.
 *
 * Pricing = the "Mina" tab of the pricing sheet:
 *   material  = grams x qty x ($/kg / 1000) x (1 + scrap)
 *   print     = print hours x qty x $/hr
 *   Bottle/jar-sized parts use John's standard price: $75 each, $55 each for
 *   10+ (the calculated cost is still recorded for reference).
 *   setup     = $200 per model (1 hr x $200/hr), only for models ordered in
 *               production quantities (3+); one-off prototypes pay no setup
 *   + shipping & handling
 *
 * Filament estimate (calibrated Dec 2026 against real jobs):
 *   Bottles/jars print as hollow shells, so weight follows SURFACE AREA:
 *   ~1.6 mm effective shell x area x density matched the 16 oz oval (81 g),
 *   K2624B 28 oz bottle (109 g) and Sunryz 360 ml (~100 g) within ~15%.
 *   Print time ~ 0.6 h + grams / 38 g-per-hour for one part, 0.3 h + grams / 38
 *   per part in batches (fits past single and 20-unit jobs within ~10%).
 */
(function (root) {
  const PRICING = {
    filamentPerKg: 25,        // $/kg
    scrapRate: 0.25,          // 25% scrap (includes supports)
    printRatePerHr: 20,       // $/hr, includes electricity
    setupFeePerModel: 200,    // $200/hr x 1 hr setup
    // Setup fee is charged per model only for production quantities.
    // Prototypes (this many or fewer of a model) never pay setup.
    setupWaivedMaxQty: 2,
    shipping: [               // ground shipping is included in piece price (matches invoices)
      { maxUnits: Infinity, fee: 0 },
    ],
    // Anything over these gets an estimate plus "we'll confirm by email"
    autoQuoteMaxHours: 150,
    autoQuoteMaxUnits: 100,
    buildVolumeMm: [256, 256, 260],
    // John's standard prices for bottle/jar-sized parts (longest side >= this):
    // $75 each, or $55 each on bulk orders. Smaller parts use the calculated price.
    bottleSizeMm: 100,
    bottleUnitPrice: 75,
    bottleBulkUnitPrice: 55,
    bulkMinQty: 10,
    minUnitPrice: 20,         // floor for small parts
    leadTimeBusinessDays: 5,  // typical ~1 week
    printHoursPerDay: 20,
  };

  const GEOMETRY = {
    shellMm: 1.6,             // effective wall+top/bottom thickness (calibrated)
    baseHours: 0.6,           // per-part overhead for a single print (heat-up, first layers)
    batchBaseHours: 0.3,      // overhead per part when several share a plate
    gramsPerHour: 38,         // calibrated on the X2D
    infill: { hollow: 0, standard: 0.15, strong: 0.4 },
  };

  const MATERIALS = {
    PLA:  { label: 'PLA',      density: 1.24, timeFactor: 1.0 },
    PETG: { label: 'PETG',     density: 1.27, timeFactor: 1.15 },
    ASA:  { label: 'ABS / ASA', density: 1.07, timeFactor: 1.1 },
    TPU:  { label: 'TPU (flexible)', density: 1.21, timeFactor: 1.8 },
  };

  const FILLS = {
    hollow:   'Hollow shell — form, fill-level & photo prototypes',
    standard: 'Standard — functional parts (15% infill)',
    strong:   'Strong — load-bearing parts (40% infill)',
  };

  /* ---------- mesh measurement ---------- */

  // positions: Float32Array of xyz triples, one triangle per 9 numbers
  // (non-indexed). Returns volume (mm^3), area (mm^2), bbox size (mm).
  function measureTriangles(positions) {
    let vol = 0, area = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i + 8 < positions.length; i += 9) {
      const ax = positions[i], ay = positions[i + 1], az = positions[i + 2];
      const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5];
      const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
      if (ax < minX) minX = ax; if (bx < minX) minX = bx; if (cx < minX) minX = cx;
      if (ay < minY) minY = ay; if (by < minY) minY = by; if (cy < minY) minY = cy;
      if (az < minZ) minZ = az; if (bz < minZ) minZ = bz; if (cz < minZ) minZ = cz;
      if (ax > maxX) maxX = ax; if (bx > maxX) maxX = bx; if (cx > maxX) maxX = cx;
      if (ay > maxY) maxY = ay; if (by > maxY) maxY = by; if (cy > maxY) maxY = cy;
      if (az > maxZ) maxZ = az; if (bz > maxZ) maxZ = bz; if (cz > maxZ) maxZ = cz;
    }
    return {
      volumeMm3: Math.abs(vol),
      areaMm2: area,
      sizeMm: [maxX - minX, maxY - minY, maxZ - minZ],
      triangles: positions.length / 9,
    };
  }

  // Parse binary or ASCII STL (ArrayBuffer) -> Float32Array of triangle xyz
  function parseSTL(buffer) {
    const dv = new DataView(buffer);
    if (buffer.byteLength >= 84) {
      const n = dv.getUint32(80, true);
      if (84 + n * 50 === buffer.byteLength) {
        const out = new Float32Array(n * 9);
        for (let t = 0; t < n; t++) {
          const o = 84 + t * 50 + 12;
          for (let k = 0; k < 9; k++) out[t * 9 + k] = dv.getFloat32(o + k * 4, true);
        }
        return out;
      }
    }
    const text = new TextDecoder().decode(buffer);
    const nums = [];
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    let m;
    while ((m = re.exec(text))) nums.push(+m[1], +m[2], +m[3]);
    if (!nums.length) throw new Error('Could not read this STL file.');
    return new Float32Array(nums);
  }

  // Turn indexed mesh data (e.g. from a STEP converter) into triangle soup
  function deindex(position, index) {
    if (!index) return position instanceof Float32Array ? position : new Float32Array(position);
    const out = new Float32Array(index.length * 3);
    for (let i = 0; i < index.length; i++) {
      out[i * 3] = position[index[i] * 3];
      out[i * 3 + 1] = position[index[i] * 3 + 1];
      out[i * 3 + 2] = position[index[i] * 3 + 2];
    }
    return out;
  }

  /* ---------- estimating ---------- */

  function fitsBuildVolume(sizeMm) {
    const a = [...sizeMm].sort((x, y) => x - y);
    const b = [...PRICING.buildVolumeMm].sort((x, y) => x - y);
    return a[0] <= b[0] && a[1] <= b[1] && a[2] <= b[2];
  }

  // geometry: {volumeMm3, areaMm2, sizeMm}; opts: {material, fill}
  function estimatePart(geometry, opts, qty = 1) {
    const mat = MATERIALS[opts.material] || MATERIALS.PLA;
    const infill = GEOMETRY.infill[opts.fill] ?? GEOMETRY.infill.hollow;
    const volCm3 = geometry.volumeMm3 / 1000;
    const shellCm3 = Math.min(volCm3, (geometry.areaMm2 / 100) * (GEOMETRY.shellMm / 10));
    const plasticCm3 = shellCm3 + Math.max(0, volCm3 - shellCm3) * infill;
    const grams = plasticCm3 * mat.density;
    const base = qty > 1 ? GEOMETRY.batchBaseHours : GEOMETRY.baseHours;
    const hours = (base + grams / GEOMETRY.gramsPerHour) * mat.timeFactor;
    return { grams, hours };
  }

  const round2 = (x) => Math.round(x * 100) / 100;

  // lines: [{name, geometry, material, fill, qty}]
  function quote(lines, today = new Date()) {
    const out = { lines: [], notes: [] };
    let totalUnits = 0, totalHours = 0, subtotal = 0;
    for (const l of lines) {
      const qty = Math.max(1, Math.floor(l.qty || 1));
      const est = estimatePart(l.geometry, l, qty);
      const material = round2(est.grams * qty * (PRICING.filamentPerKg / 1000) * (1 + PRICING.scrapRate));
      const print = round2(est.hours * qty * PRICING.printRatePerHr);
      const calcUnit = (material + print) / qty;
      const bottleSized = Math.max(...l.geometry.sizeMm) >= PRICING.bottleSizeMm;
      const standardUnit = bottleSized
        ? (qty >= PRICING.bulkMinQty ? PRICING.bottleBulkUnitPrice : PRICING.bottleUnitPrice)
        : PRICING.minUnitPrice;
      const unitPrice = bottleSized ? standardUnit : Math.max(calcUnit, standardUnit);
      const lineTotal = round2(Math.max(unitPrice, bottleSized ? 0 : calcUnit) * qty);
      const fits = fitsBuildVolume(l.geometry.sizeMm);
      out.lines.push({
        name: l.name, qty, material: l.material, fill: l.fill,
        gramsEach: round2(est.grams), hoursEach: round2(est.hours),
        materialCost: material, printCost: print,
        unitPrice: round2(lineTotal / qty), total: lineTotal, fits, bottleSized,
      });
      if (!fits) out.notes.push(`${l.name} is larger than our ${PRICING.buildVolumeMm.join(' × ')} mm print bed — we'll confirm options (split or outsourced) by email.`);
      totalUnits += qty; totalHours += est.hours * qty; subtotal += lineTotal;
    }
    const runs = out.lines.filter((x) => x.qty > PRICING.setupWaivedMaxQty).length;
    const setup = PRICING.setupFeePerModel * runs;
    const oneOff = runs === 0;
    const shipping = PRICING.shipping.find((s) => totalUnits <= s.maxUnits).fee;
    out.subtotal = round2(subtotal);
    out.setup = setup;
    out.setupWaived = oneOff;
    out.shipping = totalUnits ? shipping : 0;
    out.total = round2(subtotal + setup + out.shipping);
    out.totalUnits = totalUnits;
    out.totalHours = round2(totalHours);
    out.needsReview = totalHours > PRICING.autoQuoteMaxHours || totalUnits > PRICING.autoQuoteMaxUnits || out.lines.some((x) => !x.fits);
    if (totalHours > PRICING.autoQuoteMaxHours || totalUnits > PRICING.autoQuoteMaxUnits)
      out.notes.push('This is a large run — the price is our estimate and we\'ll confirm the final quote and schedule by email.');
    // ship date: lead time + print days, business days only
    const days = PRICING.leadTimeBusinessDays + Math.max(0, Math.ceil(totalHours / PRICING.printHoursPerDay) - 1);
    const d = new Date(today);
    let added = 0;
    while (added < days) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) added++; }
    out.estShipDate = d.toISOString().slice(0, 10);
    return out;
  }

  const api = { PRICING, GEOMETRY, MATERIALS, FILLS, parseSTL, deindex, measureTriangles, estimatePart, quote, fitsBuildVolume };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BBQuote = api;
})(typeof window !== 'undefined' ? window : globalThis);
