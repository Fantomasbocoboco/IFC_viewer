/// <reference lib="webworker" />
import * as WebIFC from 'web-ifc';
import wasmUrl from 'web-ifc/web-ifc.wasm?url';
import type {
  BatchData,
  ElementProps,
  LoadedModel,
  PropGroup,
  PropRow,
  TreeNode,
  WorkerEvent,
  WorkerRequest,
} from './types';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const api = new WebIFC.IfcAPI();
let ready: Promise<void> | null = null;
let modelID = -1;
let units: Record<string, string> = {};
let parentOf = new Map<number, number>();

function post(msg: WorkerEvent, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

function init() {
  if (!ready) ready = api.Init(() => new URL(wasmUrl, self.location.href).href, true);
  return ready;
}

/* ------------------------------------------------------------------ */
/* Array tipizzati che crescono                                        */
/* ------------------------------------------------------------------ */

class GrowF32 {
  a = new Float32Array(1 << 16);
  n = 0;
  reserve(k: number) {
    if (this.n + k <= this.a.length) return;
    let cap = this.a.length * 2;
    while (cap < this.n + k) cap *= 2;
    const b = new Float32Array(cap);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  done() {
    return this.a.slice(0, this.n);
  }
}

class GrowU32 {
  a = new Uint32Array(1 << 16);
  n = 0;
  reserve(k: number) {
    if (this.n + k <= this.a.length) return;
    let cap = this.a.length * 2;
    while (cap < this.n + k) cap *= 2;
    const b = new Uint32Array(cap);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  done() {
    return this.a.slice(0, this.n);
  }
}

class BatchBuilder {
  pos = new GrowF32();
  nor = new GrowF32();
  col = new GrowF32();
  ids = new GrowF32();
  idx = new GrowU32();
  vCount = 0;
  constructor(public transparent: boolean) {}

  add(id: number, verts: Float32Array, indices: Uint32Array, m: number[], c: WebIFC.Color) {
    const nv = verts.length / 6;
    this.pos.reserve(nv * 3);
    this.nor.reserve(nv * 3);
    this.col.reserve(nv * 4);
    this.ids.reserve(nv);
    this.idx.reserve(indices.length);
    const P = this.pos.a, N = this.nor.a, C = this.col.a, I = this.ids.a;
    let p = this.pos.n, c4 = this.col.n, k = this.ids.n;
    for (let i = 0; i < nv; i++) {
      const x = verts[i * 6], y = verts[i * 6 + 1], z = verts[i * 6 + 2];
      const nx = verts[i * 6 + 3], ny = verts[i * 6 + 4], nz = verts[i * 6 + 5];
      // matrice 4x4 column-major
      P[p] = m[0] * x + m[4] * y + m[8] * z + m[12];
      P[p + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      P[p + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      let tx = m[0] * nx + m[4] * ny + m[8] * nz;
      let ty = m[1] * nx + m[5] * ny + m[9] * nz;
      let tz = m[2] * nx + m[6] * ny + m[10] * nz;
      const l = Math.hypot(tx, ty, tz) || 1;
      N[p] = tx / l;
      N[p + 1] = ty / l;
      N[p + 2] = tz / l;
      p += 3;
      C[c4] = c.x;
      C[c4 + 1] = c.y;
      C[c4 + 2] = c.z;
      C[c4 + 3] = c.w;
      c4 += 4;
      I[k++] = id;
    }
    this.pos.n = p;
    this.nor.n = p;
    this.col.n = c4;
    this.ids.n = k;
    const X = this.idx.a;
    let q = this.idx.n;
    const base = this.vCount;
    for (let i = 0; i < indices.length; i++) X[q++] = indices[i] + base;
    this.idx.n = q;
    this.vCount += nv;
    return nv;
  }

  build(): BatchData {
    return {
      positions: this.pos.done(),
      normals: this.nor.done(),
      colors: this.col.done(),
      ids: this.ids.done(),
      indices: this.idx.done(),
      transparent: this.transparent,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Lettura valori IFC                                                  */
/* ------------------------------------------------------------------ */

const SI_PREFIX: Record<string, string> = {
  EXA: 'E', PETA: 'P', TERA: 'T', GIGA: 'G', MEGA: 'M', KILO: 'k', HECTO: 'h', DECA: 'da',
  DECI: 'd', CENTI: 'c', MILLI: 'm', MICRO: 'µ', NANO: 'n',
};
const SI_NAME: Record<string, string> = {
  METRE: 'm', SQUARE_METRE: 'm²', CUBIC_METRE: 'm³', GRAM: 'g', SECOND: 's', RADIAN: 'rad',
  NEWTON: 'N', PASCAL: 'Pa', JOULE: 'J', WATT: 'W', KELVIN: 'K', DEGREE_CELSIUS: '°C',
};
const CONV_NAME: Record<string, string> = {
  DEGREE: '°', FOOT: 'ft', INCH: 'in', 'SQUARE FOOT': 'ft²', 'CUBIC FOOT': 'ft³', POUND: 'lb',
};

function raw(v: any): any {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map(raw);
  if (typeof v !== 'object') return v;
  if (v._representationValue !== undefined) return v._representationValue;
  if (v.value !== undefined) return v.value;
  return null;
}

function fmtNumber(n: number) {
  if (!isFinite(n)) return String(n);
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 1 : abs >= 1 ? 3 : 5;
  return n.toLocaleString('it-IT', { maximumFractionDigits: digits });
}

function fmt(v: any): string {
  const r = raw(v);
  if (r == null) return '';
  if (Array.isArray(r)) return r.map((x) => fmt(x)).join(', ');
  if (typeof r === 'number') return fmtNumber(r);
  if (typeof r === 'boolean') return r ? 'Sì' : 'No';
  const s = String(r);
  if (v && typeof v === 'object' && /BOOLEAN|LOGICAL/.test(v.name ?? '')) {
    if (s === 'T' || s === '.T.') return 'Sì';
    if (s === 'F' || s === '.F.') return 'No';
  }
  return s;
}

function unitForMeasure(v: any): string {
  const name: string = v?.name ?? '';
  if (/AREAMEASURE/.test(name)) return units.AREAUNIT ?? '';
  if (/VOLUMEMEASURE/.test(name)) return units.VOLUMEUNIT ?? '';
  if (/LENGTHMEASURE/.test(name)) return units.LENGTHUNIT ?? '';
  if (/MASSMEASURE/.test(name)) return units.MASSUNIT ?? '';
  if (/PLANEANGLEMEASURE/.test(name)) return units.PLANEANGLEUNIT ?? '';
  return '';
}

function withUnit(v: any, explicit?: string) {
  const s = fmt(v);
  if (!s) return s;
  const u = explicit ?? unitForMeasure(v);
  return u ? `${s} ${u}` : s;
}

function line(id: number, flatten = false): any {
  try {
    return api.GetLine(modelID, id, flatten);
  } catch {
    return null;
  }
}

function typeName(code: number) {
  try {
    return api.GetNameFromTypeCode(code) || String(code);
  } catch {
    return String(code);
  }
}

function refId(r: any): number | null {
  if (r == null) return null;
  if (typeof r === 'number') return r;
  if (r.expressID !== undefined) return r.expressID;
  if (r.value !== undefined && typeof r.value === 'number') return r.value;
  return null;
}

function readUnits() {
  units = {};
  try {
    const ids = api.GetLineIDsWithType(modelID, WebIFC.IFCPROJECT);
    if (ids.size() === 0) return;
    const proj = line(ids.get(0));
    const uaId = refId(proj?.UnitsInContext);
    if (uaId == null) return;
    const ua = line(uaId);
    for (const ref of ua?.Units ?? []) {
      const u = line(refId(ref) ?? -1);
      if (!u) continue;
      const ut = raw(u.UnitType);
      if (!ut) continue;
      const tn = typeName(u.type).toUpperCase();
      if (tn === 'IFCSIUNIT') {
        const name = raw(u.Name) as string;
        const pre = SI_PREFIX[raw(u.Prefix) ?? ''] ?? '';
        const base = SI_NAME[name] ?? name?.toLowerCase() ?? '';
        units[ut] = pre + base;
      } else if (tn === 'IFCCONVERSIONBASEDUNIT') {
        const name = String(raw(u.Name) ?? '').toUpperCase();
        units[ut] = CONV_NAME[name] ?? String(raw(u.Name) ?? '').toLowerCase();
      }
    }
  } catch {
    /* unità non disponibili */
  }
}

/* ------------------------------------------------------------------ */
/* Apertura modello                                                    */
/* ------------------------------------------------------------------ */

async function open(fileName: string, buffer: ArrayBuffer) {
  post({ ev: 'progress', stage: 'Avvio motore IFC…', p: 0 });
  await init();
  if (modelID >= 0) {
    try {
      api.CloseModel(modelID);
    } catch {
      /* ignora */
    }
    modelID = -1;
  }
  post({ ev: 'progress', stage: 'Lettura file…', p: 0.02 });
  modelID = api.OpenModel(new Uint8Array(buffer), {
    COORDINATE_TO_ORIGIN: true,
    CIRCLE_SEGMENTS: 16,
  });
  if (modelID < 0) throw new Error('Il file non sembra un IFC valido.');
  readUnits();

  const opaque = new BatchBuilder(false);
  const transp = new BatchBuilder(true);
  const ranges: number[] = [];
  const categories: Record<string, number[]> = {};
  let elementCount = 0;
  let lastReport = 0;

  api.StreamAllMeshes(
    modelID,
    (mesh, index, total) => {
      const id = mesh.expressID;
      const geoms = mesh.geometries;
      // inizio intervalli per questo elemento in ciascun batch
      const startV = [opaque.vCount, transp.vCount];
      const startI = [opaque.idx.n, transp.idx.n];
      for (let i = 0; i < geoms.size(); i++) {
        const pg = geoms.get(i);
        if (pg.geomType !== undefined && pg.geomType !== 0) continue; // solo triangoli
        const g = api.GetGeometry(modelID, pg.geometryExpressID);
        const verts = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
        const idx = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
        if (verts.length && idx.length) {
          const target = pg.color.w < 0.999 ? transp : opaque;
          target.add(id, verts, idx, pg.flatTransformation, pg.color);
        }
        g.delete();
      }
      let has = false;
      const bs = [opaque, transp];
      for (let b = 0; b < 2; b++) {
        const vn = bs[b].vCount - startV[b];
        if (vn > 0) {
          ranges.push(id, b, startV[b], vn, startI[b], bs[b].idx.n - startI[b]);
          has = true;
        }
      }
      if (has) {
        elementCount++;
        const tn = typeName(api.GetLineType(modelID, id));
        (categories[tn] ??= []).push(id);
      }
      const p = total ? index / total : 0;
      if (p - lastReport > 0.02) {
        lastReport = p;
        post({ ev: 'progress', stage: 'Costruzione geometria…', p: 0.05 + p * 0.8 });
      }
    },
    true,
  );

  post({ ev: 'progress', stage: 'Struttura spaziale…', p: 0.88 });
  const tree = await buildTree();

  let schema = '';
  try {
    schema = api.GetModelSchema(modelID);
  } catch {
    /* ignora */
  }
  let application = '';
  try {
    const h = api.GetHeaderLine(modelID, WebIFC.FILE_NAME);
    application = [raw(h?.arguments?.[5]), raw(h?.arguments?.[4])].filter(Boolean).join(' · ');
  } catch {
    /* ignora */
  }

  const batches = [opaque.build(), transp.build()].filter((b) => b.indices.length > 0);
  const triangleCount = batches.reduce((s, b) => s + b.indices.length / 3, 0);
  const model: LoadedModel = {
    batches,
    ranges: Int32Array.from(ranges),
    categories,
    tree,
    info: {
      fileName,
      schema,
      application,
      projectName: tree?.n ?? '',
      elementCount,
      triangleCount,
    },
  };
  const transfer: Transferable[] = [model.ranges.buffer];
  for (const b of batches) {
    transfer.push(b.positions.buffer, b.normals.buffer, b.colors.buffer, b.ids.buffer, b.indices.buffer);
  }
  post({ ev: 'progress', stage: 'Preparazione vista…', p: 0.95 });
  post({ ev: 'loaded', model }, transfer);
}

async function buildTree(): Promise<TreeNode | null> {
  parentOf = new Map();
  try {
    const root = await api.properties.getSpatialStructure(modelID, false);
    const walk = (n: any, parent: number | null): TreeNode => {
      if (parent != null) parentOf.set(n.expressID, parent);
      const l = line(n.expressID);
      const name = fmt(l?.LongName) && /STOREY|SITE|BUILDING|SPACE/i.test(n.type)
        ? `${fmt(l?.Name)} ${fmt(l?.LongName) !== fmt(l?.Name) ? '– ' + fmt(l?.LongName) : ''}`.trim()
        : fmt(l?.Name);
      return {
        id: n.expressID,
        t: prettyType(n.type),
        n: name,
        c: (n.children ?? []).map((c: any) => walk(c, n.expressID)),
      };
    };
    return walk(root, null);
  } catch (e) {
    console.warn('Albero spaziale non disponibile', e);
    return null;
  }
}

function prettyType(t: string) {
  if (!t) return '';
  if (/^IFC[A-Z0-9]+$/.test(t)) return typeName(api.GetTypeCodeFromName(t)) || t;
  return t;
}

/* ------------------------------------------------------------------ */
/* Proprietà                                                           */
/* ------------------------------------------------------------------ */

function propertyValue(p: any): string {
  const tn = typeName(p.type).toUpperCase();
  const explicitUnit = p.Unit ? unitLabel(refId(p.Unit)) : undefined;
  switch (tn) {
    case 'IFCPROPERTYSINGLEVALUE':
      return withUnit(p.NominalValue, explicitUnit);
    case 'IFCPROPERTYENUMERATEDVALUE':
      return (p.EnumerationValues ?? []).map((v: any) => fmt(v)).join(', ');
    case 'IFCPROPERTYLISTVALUE':
      return (p.ListValues ?? []).map((v: any) => withUnit(v, explicitUnit)).join(', ');
    case 'IFCPROPERTYBOUNDEDVALUE': {
      const lo = withUnit(p.LowerBoundValue, explicitUnit);
      const hi = withUnit(p.UpperBoundValue, explicitUnit);
      return [lo, hi].filter(Boolean).join(' – ');
    }
    case 'IFCPROPERTYTABLEVALUE':
      return '(tabella)';
    case 'IFCPROPERTYREFERENCEVALUE':
      return fmt(p.UsageName) || '(riferimento)';
    case 'IFCCOMPLEXPROPERTY':
      return (p.HasProperties ?? [])
        .map((r: any) => {
          const sp = line(refId(r) ?? -1);
          return sp ? `${fmt(sp.Name)}: ${propertyValue(sp)}` : '';
        })
        .filter(Boolean)
        .join('; ');
    default:
      return '';
  }
}

function unitLabel(id: number | null): string | undefined {
  if (id == null) return undefined;
  const u = line(id);
  if (!u) return undefined;
  const tn = typeName(u.type).toUpperCase();
  if (tn === 'IFCSIUNIT') {
    const name = raw(u.Name) as string;
    return (SI_PREFIX[raw(u.Prefix) ?? ''] ?? '') + (SI_NAME[name] ?? name?.toLowerCase() ?? '');
  }
  if (tn === 'IFCCONVERSIONBASEDUNIT') return CONV_NAME[String(raw(u.Name)).toUpperCase()] ?? fmt(u.Name);
  return undefined;
}

const QTY_UNIT: Record<string, string> = {
  IFCQUANTITYLENGTH: 'LENGTHUNIT',
  IFCQUANTITYAREA: 'AREAUNIT',
  IFCQUANTITYVOLUME: 'VOLUMEUNIT',
  IFCQUANTITYWEIGHT: 'MASSUNIT',
  IFCQUANTITYTIME: 'TIMEUNIT',
};

function quantityRow(q: any): PropRow | null {
  const tn = typeName(q.type).toUpperCase();
  const key = Object.keys(q).find((k) => /Value$/.test(k) && k !== 'Formula');
  if (!key) return null;
  const u = q.Unit ? unitLabel(refId(q.Unit)) : units[QTY_UNIT[tn] ?? ''] ?? '';
  return [fmt(q.Name), withUnit(q[key], u)];
}

function collectMaterials(obj: any, out: string[], seen = new Set<number>()) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((o) => collectMaterials(o, out, seen));
    return;
  }
  if (obj.expressID !== undefined) {
    if (seen.has(obj.expressID)) return;
    seen.add(obj.expressID);
  }
  const tn = obj.type !== undefined && obj.expressID !== undefined ? typeName(obj.type).toUpperCase() : '';
  if (tn === 'IFCMATERIALLAYER') {
    const name = fmt(obj.Material?.Name) || fmt(obj.Name) || 'Strato';
    const t = withUnit(obj.LayerThickness, units.LENGTHUNIT ?? '');
    out.push(t ? `${name} — ${t}` : name);
    return;
  }
  if (tn === 'IFCMATERIALPROFILE') {
    const name = fmt(obj.Material?.Name) || fmt(obj.Name) || 'Profilo';
    const prof = fmt(obj.Profile?.ProfileName);
    out.push(prof ? `${name} — ${prof}` : name);
    return;
  }
  if (tn === 'IFCMATERIALCONSTITUENT') {
    const name = fmt(obj.Material?.Name) || fmt(obj.Name);
    if (name) out.push(name);
    return;
  }
  if (tn === 'IFCMATERIAL') {
    const name = fmt(obj.Name);
    if (name) out.push(name);
    return;
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === 'object') collectMaterials(v, out, seen);
  }
}

async function getProps(id: number): Promise<ElementProps | null> {
  if (modelID < 0) return null;
  const l = line(id);
  if (!l) return null;
  const type = typeName(l.type);
  const attributes: PropRow[] = [];
  const add = (k: string, v: any) => {
    const s = fmt(v);
    if (s) attributes.push([k, s]);
  };
  add('Nome', l.Name);
  add('Descrizione', l.Description);
  add('Tipo oggetto', l.ObjectType);
  add('Tipo predefinito', l.PredefinedType);
  add('Tag', l.Tag);
  add('Nome lungo', l.LongName);
  add('Quota', l.Elevation);
  add('GlobalId', l.GlobalId);
  attributes.push(['Express ID', String(id)]);

  // contenitore spaziale
  const parent = parentOf.get(id);
  if (parent != null) {
    const pl = line(parent);
    if (pl) attributes.push(['Contenuto in', `${fmt(pl.Name) || typeName(pl.type)} (${typeName(pl.type)})`]);
  }

  const groups: PropGroup[] = [];

  // tipo
  try {
    const types = await api.properties.getTypeProperties(modelID, id, false);
    for (const t of types ?? []) {
      const rows: PropRow[] = [['Classe', typeName(t.type)]];
      if (fmt(t.Name)) rows.push(['Nome', fmt(t.Name)]);
      if (fmt(t.ElementType)) rows.push(['Tipo elemento', fmt(t.ElementType)]);
      if (fmt(t.PredefinedType)) rows.push(['Tipo predefinito', fmt(t.PredefinedType)]);
      groups.push({ title: 'Tipo', rows });
    }
  } catch {
    /* ignora */
  }

  // materiali
  try {
    const mats = await api.properties.getMaterialsProperties(modelID, id, true, true);
    const names: string[] = [];
    collectMaterials(mats, names);
    const uniq = [...new Set(names)];
    if (uniq.length) groups.push({ title: 'Materiali', rows: uniq.map((n, i) => [String(i + 1), n]) });
  } catch {
    /* ignora */
  }

  // property set e quantità
  try {
    const psets = await api.properties.getPropertySets(modelID, id, false, true);
    const seen = new Set<number>();
    for (const ps of psets ?? []) {
      if (seen.has(ps.expressID)) continue;
      seen.add(ps.expressID);
      const rows: PropRow[] = [];
      if (ps.HasProperties) {
        for (const r of ps.HasProperties) {
          const p = refId(r) != null && typeof r === 'object' && r.Name === undefined ? line(refId(r)!) : r;
          if (!p) continue;
          const v = propertyValue(p);
          rows.push([fmt(p.Name), v]);
        }
      }
      if (ps.Quantities) {
        for (const r of ps.Quantities) {
          const q = refId(r) != null && typeof r === 'object' && r.Name === undefined ? line(refId(r)!) : r;
          if (!q) continue;
          const row = quantityRow(q);
          if (row) rows.push(row);
        }
      }
      if (rows.length) {
        rows.sort((a, b) => a[0].localeCompare(b[0], 'it'));
        groups.push({ title: fmt(ps.Name) || typeName(ps.type), rows });
      }
    }
  } catch (e) {
    console.warn(e);
  }

  // Quantità prima, poi Pset_*, poi il resto in ordine alfabetico
  const fixed = groups.filter((g) => g.title === 'Tipo' || g.title === 'Materiali');
  const rest = groups.filter((g) => !fixed.includes(g)).sort((a, b) => a.title.localeCompare(b.title, 'it'));

  return { id, type, name: fmt(l.Name), attributes, groups: [...fixed, ...rest] };
}

/* ------------------------------------------------------------------ */

ctx.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.cmd === 'open') {
      await open(msg.fileName, msg.buffer);
    } else if (msg.cmd === 'props') {
      const data = await getProps(msg.id);
      post({ ev: 'props', reqId: msg.reqId, data });
    }
  } catch (err: any) {
    console.error(err);
    post({
      ev: 'error',
      message: err?.message ?? String(err),
      reqId: msg.cmd === 'props' ? msg.reqId : undefined,
    });
  }
};
