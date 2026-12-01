import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { Viewer, fmtM, type SectionAxis, type SnapKind, type SnapResult } from './viewer';
import { icons, toolLabels } from './icons';
import { deleteRecent, listRecent, loadRecent, saveRecent } from './recent';
import type { ElementProps, LoadedModel, TreeNode, WorkerEvent, WorkerRequest } from './types';

/* ------------------------------------------------------------------ */
/* Utilità DOM                                                         */
/* ------------------------------------------------------------------ */

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function fmtSize(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function fmtDate(t: number) {
  return new Date(t).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

let toastTimer = 0;
function toast(msg: string, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ */
/* Icone                                                               */
/* ------------------------------------------------------------------ */

$('btn-tree').innerHTML = icons.menu;
$('btn-open').innerHTML = icons.folder;
$('props-close').innerHTML = icons.close;
$('empty-logo').innerHTML = icons.logo;
document.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => (b.innerHTML = icons.close));
document.querySelectorAll<HTMLButtonElement>('#toolbar [data-tool]').forEach((b) => {
  const [icon, label] = toolLabels[b.dataset.tool!];
  b.innerHTML = `${icons[icon]}<span>${label}</span>`;
  b.disabled = true;
});

/* ------------------------------------------------------------------ */
/* Viewer e worker                                                     */
/* ------------------------------------------------------------------ */

const viewer = new Viewer($('canvas-host'), $('labels'));
(window as any).__viewer = viewer; // utile per il debug

const worker = new Worker(new URL('./ifc.worker.ts', import.meta.url), { type: 'module' });
let reqCounter = 0;
const pending = new Map<number, (d: ElementProps | null) => void>();
let model: LoadedModel | null = null;
let loading = false;

function send(msg: WorkerRequest, transfer: Transferable[] = []) {
  worker.postMessage(msg, transfer);
}

worker.onmessage = (e: MessageEvent<WorkerEvent>) => {
  const m = e.data;
  switch (m.ev) {
    case 'progress':
      $('loading-stage').textContent = m.stage;
      $('loading-bar').style.width = `${Math.round(m.p * 100)}%`;
      break;
    case 'loaded':
      onLoaded(m.model);
      break;
    case 'props':
      pending.get(m.reqId)?.(m.data);
      pending.delete(m.reqId);
      break;
    case 'error':
      if (m.reqId != null) {
        pending.get(m.reqId)?.(null);
        pending.delete(m.reqId);
      } else {
        setLoading(false);
        toast(`Errore: ${m.message}`, 5000);
      }
      break;
  }
};
worker.onerror = (e) => {
  setLoading(false);
  toast(`Errore del motore IFC: ${e.message || 'sconosciuto'}`, 5000);
};

function requestProps(id: number) {
  return new Promise<ElementProps | null>((resolve) => {
    const reqId = ++reqCounter;
    pending.set(reqId, resolve);
    send({ cmd: 'props', id, reqId });
  });
}

/* ------------------------------------------------------------------ */
/* Apertura file                                                       */
/* ------------------------------------------------------------------ */

function setLoading(on: boolean, fileName = '') {
  loading = on;
  $('loading').hidden = !on;
  if (on) {
    $('loading-file').textContent = fileName;
    $('loading-bar').style.width = '0%';
    $('loading-stage').textContent = 'Caricamento…';
  }
}

async function openBuffer(name: string, data: ArrayBuffer, remember = true) {
  if (loading) return;
  const head = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(64, data.byteLength)));
  if (!head.includes('ISO-10303-21')) {
    if (head.startsWith('PK')) toast('I file .ifczip vanno prima estratti: apri l\'IFC contenuto nello zip.', 5000);
    else toast('Questo file non sembra un IFC (manca l\'intestazione ISO-10303-21).', 5000);
    return;
  }
  closePanels();
  setLoading(true, `${name} · ${fmtSize(data.byteLength)}`);
  if (remember) await saveRecent(name, data);
  send({ cmd: 'open', fileName: name, buffer: data }, [data]);
}

async function openFile(file: File) {
  try {
    const data = await file.arrayBuffer();
    await openBuffer(file.name, data);
  } catch (e: any) {
    setLoading(false);
    toast(`Impossibile leggere il file: ${e?.message ?? e}`, 5000);
  }
}

const fileInput = $<HTMLInputElement>('file-input');
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) openFile(f);
});
document.querySelectorAll<HTMLElement>('[data-action="pick"]').forEach((b) =>
  b.addEventListener('click', () => fileInput.click()),
);

// Trascina e rilascia (desktop / iPad)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) openFile(f);
});

// File aperti dal sistema (PWA installata su desktop Chrome/Edge)
if ('launchQueue' in window) {
  (window as any).launchQueue.setConsumer(async (params: any) => {
    const h = params.files?.[0];
    if (h) openFile(await h.getFile());
  });
}

function onLoaded(m: LoadedModel) {
  model = m;
  viewer.load(m);
  setLoading(false);
  $('empty').hidden = true;
  $('file-name').textContent = m.info.fileName;
  $('file-meta').textContent = [m.info.schema, `${m.info.elementCount.toLocaleString('it-IT')} elementi`]
    .filter(Boolean)
    .join(' · ');
  $('model-info').textContent = [m.info.projectName, m.info.application].filter(Boolean).join(' · ');
  $<HTMLButtonElement>('btn-tree').disabled = !m.tree;
  document.querySelectorAll<HTMLButtonElement>('#toolbar [data-tool]').forEach((b) => (b.disabled = false));
  setTool('xray', false);
  setSection(false);
  setMeasure(false);
  selectElement(null);
  buildCategories();
  buildTree();
  refreshRecent();
  if (m.info.elementCount === 0) toast('Il modello non contiene geometria visualizzabile.', 4000);
}

/* ------------------------------------------------------------------ */
/* Recenti                                                             */
/* ------------------------------------------------------------------ */

async function refreshRecent() {
  const items = await listRecent();
  for (const host of [$('recent-empty'), $('recent-sheet')]) {
    if (!items.length) {
      host.innerHTML = host.id === 'recent-sheet' ? '<p class="muted">Nessun file recente.</p>' : '';
      continue;
    }
    host.innerHTML =
      '<h3>Recenti</h3>' +
      items
        .map(
          (it) => `<div class="recent-item" data-key="${esc(it.key)}">
            <button class="recent-open">${icons.file}<span><b>${esc(it.name)}</b><small>${fmtSize(it.size)} · ${fmtDate(it.date)}</small></span></button>
            <button class="icon-btn small recent-del" aria-label="Rimuovi">${icons.trash}</button>
          </div>`,
        )
        .join('');
  }
}

document.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const item = t.closest<HTMLElement>('.recent-item');
  if (!item) return;
  const key = item.dataset.key!;
  if (t.closest('.recent-del')) {
    await deleteRecent(key);
    refreshRecent();
    return;
  }
  if (t.closest('.recent-open')) {
    const r = await loadRecent(key);
    if (r) openBuffer(r.name, r.data, false);
    else {
      toast('File non più disponibile.');
      refreshRecent();
    }
  }
});

refreshRecent();

/* ------------------------------------------------------------------ */
/* Pannelli                                                            */
/* ------------------------------------------------------------------ */

const panels = ['tree-panel', 'cat-panel', 'open-panel', 'views-menu'];

function closePanels(except?: string) {
  for (const p of panels) if (p !== except) $(p).hidden = true;
  $('scrim').hidden = except !== 'tree-panel';
  document.querySelectorAll('#toolbar [data-tool="categories"],#toolbar [data-tool="views"]').forEach((b) => {
    const tool = (b as HTMLElement).dataset.tool;
    b.classList.toggle('on', (tool === 'categories' && except === 'cat-panel') || (tool === 'views' && except === 'views-menu'));
  });
}

function togglePanel(id: string) {
  const open = $(id).hidden;
  closePanels(open ? id : undefined);
  $(id).hidden = !open;
  if (open && id !== 'views-menu' && id !== 'tree-panel') $('props').hidden = true;
}

document.querySelectorAll<HTMLElement>('[data-close]').forEach((b) =>
  b.addEventListener('click', () => closePanels()),
);
$('scrim').addEventListener('click', () => closePanels());
$('btn-tree').addEventListener('click', () => togglePanel('tree-panel'));
$('btn-open').addEventListener('click', () => {
  refreshRecent();
  togglePanel('open-panel');
});

/* ------------------------------------------------------------------ */
/* Barra strumenti                                                     */
/* ------------------------------------------------------------------ */

function setTool(tool: string, on: boolean) {
  document.querySelector(`#toolbar [data-tool="${tool}"]`)?.classList.toggle('on', on);
}

$('toolbar').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tool]');
  if (!b || b.disabled) return;
  switch (b.dataset.tool) {
    case 'fit':
      closePanels();
      viewer.fitAll();
      break;
    case 'views':
      togglePanel('views-menu');
      break;
    case 'showall':
      closePanels();
      viewer.showAll();
      syncCategoryChecks();
      syncTreeEyes();
      toast('Tutti gli elementi visibili');
      break;
    case 'xray':
      viewer.setXray(!viewer.xrayOn);
      setTool('xray', viewer.xrayOn);
      break;
    case 'section':
      setSection(Boolean($('section-bar').hidden));
      break;
    case 'measure':
      setMeasure(Boolean($('measure-bar').hidden));
      break;
    case 'categories':
      togglePanel('cat-panel');
      break;
  }
});

$('views-menu').addEventListener('click', (e) => {
  const v = (e.target as HTMLElement).closest<HTMLElement>('[data-view]')?.dataset.view as any;
  if (!v) return;
  viewer.setView(v);
  closePanels();
});

/* ---- Sezione ---- */

let sectionAxis: SectionAxis = 'y';
let sectionFlip = false;
const range = $<HTMLInputElement>('section-range');

function setSection(on: boolean) {
  $('section-bar').hidden = !on;
  setTool('section', on);
  viewer.setSection(on, sectionAxis, +range.value / 1000, sectionFlip);
}

range.addEventListener('input', () => viewer.setSection(true, sectionAxis, +range.value / 1000, sectionFlip));
$('section-axis').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-axis]');
  if (!b) return;
  sectionAxis = b.dataset.axis as SectionAxis;
  $('section-axis').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  range.value = sectionAxis === 'y' ? '600' : '500';
  viewer.setSection(true, sectionAxis, +range.value / 1000, sectionFlip);
});
$('section-flip').addEventListener('click', () => {
  sectionFlip = !sectionFlip;
  $('section-flip').classList.toggle('on', sectionFlip);
  viewer.setSection(true, sectionAxis, +range.value / 1000, sectionFlip);
});

/* ---- Misura ---- */

let measuring = false;
const SNAP_NAME: Record<SnapKind, string> = {
  vertex: 'vertice',
  midpoint: 'punto medio',
  edge: 'spigolo',
  face: 'superficie',
};

function measureText(main: string, sub = '') {
  $('measure-text').innerHTML = `<b>${esc(main)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}`;
}

function measureIdle() {
  measureText('Tocca il primo punto', 'Tieni premuto per mirare');
}

function setMeasure(on: boolean) {
  measuring = on;
  $('measure-bar').hidden = !on;
  setTool('measure', on);
  if (on) {
    measureIdle();
    selectElement(null);
  } else {
    exitAim(false);
    viewer.clearMeasures();
  }
}

function commitMeasure(s: SnapResult | null) {
  if (!s) return;
  const info = viewer.addMeasurePoint(s.point);
  if (!info) {
    measureText(`Primo punto: ${SNAP_NAME[s.kind]}`, 'Ora il secondo punto');
  } else {
    measureText(fmtM(info.dist), `↕ ${fmtM(info.vertical)}   ⟷ ${fmtM(info.horizontal)}`);
  }
}

$('measure-undo').addEventListener('click', () => {
  viewer.undoMeasure();
  if (viewer.pendingMeasurePoint) measureText('Tocca il secondo punto');
  else measureIdle();
});
$('measure-clear').addEventListener('click', () => {
  viewer.clearMeasures();
  measureIdle();
});

/* ------------------------------------------------------------------ */
/* Tocco sul modello: selezione / misura                               */
/* ------------------------------------------------------------------ */

const canvas = viewer.renderer.domElement;
const activePointers = new Map<number, { x: number; y: number; t: number; x0: number; y0: number }>();
let multiTouch = false;
let lastTap = { t: 0, x: 0, y: 0 };

/** Mira di precisione: tenendo premuto, il punto si sposta sopra il dito per non coprirlo. */
const AIM_DELAY = 220;
const AIM_OFFSET = 72;
let aim: { pointerId: number; timer: number; active: boolean; snap: SnapResult | null } | null = null;

function updateAim(x: number, y: number) {
  if (!aim?.active) return;
  const rect = canvas.getBoundingClientRect();
  const ty = y - AIM_OFFSET;
  aim.snap = viewer.snap(x, ty);
  viewer.setMeasurePreview(aim.snap, { x: x - rect.left, y: ty - rect.top });
  if (aim.snap) measureText(`Aggancio: ${SNAP_NAME[aim.snap.kind]}`, 'Solleva per fissare');
  else measureText('Nessuna superficie', 'Sposta il mirino sul modello');
}

function exitAim(commit: boolean) {
  if (!aim) return;
  clearTimeout(aim.timer);
  const s = aim.snap;
  const wasActive = aim.active;
  aim = null;
  viewer.controls.enabled = true;
  viewer.setMeasurePreview(null);
  if (!wasActive) return;
  if (commit && s) commitMeasure(s);
  else if (viewer.pendingMeasurePoint) measureText('Tocca il secondo punto');
  else measureIdle();
}

let hoverFrame = 0;
function hoverPreview(x: number, y: number) {
  cancelAnimationFrame(hoverFrame);
  hoverFrame = requestAnimationFrame(() => viewer.setMeasurePreview(viewer.snap(x, y)));
}

canvas.addEventListener('pointerdown', (e) => {
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: performance.now() });
  if (activePointers.size > 1) {
    multiTouch = true;
    exitAim(false);
  }
  closePanels();
  if (measuring && e.pointerType !== 'mouse' && activePointers.size === 1 && viewer.hasModel) {
    const id = e.pointerId;
    aim = {
      pointerId: id,
      active: false,
      snap: null,
      timer: window.setTimeout(() => {
        if (!aim || aim.pointerId !== id) return;
        aim.active = true;
        viewer.controls.enabled = false;
        const p = activePointers.get(id);
        if (p) updateAim(p.x, p.y);
      }, AIM_DELAY),
    };
  }
});

canvas.addEventListener('pointermove', (e) => {
  const p = activePointers.get(e.pointerId);
  if (p) {
    p.x = e.clientX;
    p.y = e.clientY;
  }
  if (aim && aim.pointerId === e.pointerId) {
    if (aim.active) updateAim(e.clientX, e.clientY);
    else if (p && Math.hypot(p.x - p.x0, p.y - p.y0) > 8) exitAim(false); // è una rotazione
    return;
  }
  if (measuring && e.pointerType === 'mouse' && e.buttons === 0) hoverPreview(e.clientX, e.clientY);
});

canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') viewer.setMeasurePreview(null);
});

canvas.addEventListener('pointerup', (e) => {
  const start = activePointers.get(e.pointerId);
  activePointers.delete(e.pointerId);
  const wasMulti = multiTouch;
  if (activePointers.size === 0) multiTouch = false;
  if (aim && aim.pointerId === e.pointerId) {
    if (aim.active) {
      exitAim(true);
      return;
    }
    exitAim(false);
  }
  if (!start || wasMulti) return;
  const moved = Math.hypot(e.clientX - start.x0, e.clientY - start.y0);
  if (moved > 8 || performance.now() - start.t > 450) return;
  onTap(e.clientX, e.clientY);
});

canvas.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) multiTouch = false;
  if (aim && aim.pointerId === e.pointerId) exitAim(false);
});

function onTap(x: number, y: number) {
  if (!viewer.hasModel) return;

  if (measuring) {
    commitMeasure(viewer.snap(x, y));
    return;
  }

  const now = performance.now();
  const isDouble = now - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30;
  lastTap = { t: isDouble ? 0 : now, x, y };
  const hit = viewer.pick(x, y);
  if (isDouble && hit) {
    viewer.fitElement(hit.id);
    return;
  }
  selectElement(hit?.id ?? null);
}

/* ------------------------------------------------------------------ */
/* Proprietà                                                           */
/* ------------------------------------------------------------------ */

let currentProps: ElementProps | null = null;
let propsReq = 0;

async function selectElement(id: number | null) {
  viewer.select(id);
  highlightTreeRow(id);
  const sheet = $('props');
  if (id == null) {
    sheet.hidden = true;
    currentProps = null;
    return;
  }
  sheet.hidden = false;
  $('props-type').textContent = '';
  $('props-name').textContent = 'Caricamento…';
  $('props-body').innerHTML = '';
  const my = ++propsReq;
  const p = await requestProps(id);
  if (my !== propsReq) return;
  currentProps = p;
  if (!p) {
    $('props-name').textContent = `Elemento #${id}`;
    $('props-body').innerHTML = '<p class="muted pad">Proprietà non disponibili.</p>';
    return;
  }
  $('props-type').textContent = p.type;
  $('props-name').textContent = p.name || `#${p.id}`;
  const table = (rows: [string, string][]) =>
    `<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v) || '<span class="muted">—</span>'}</td></tr>`).join('')}</table>`;
  let html = `<details open><summary>Attributi</summary>${table(p.attributes)}</details>`;
  for (const g of p.groups) {
    html += `<details${g.title === 'Materiali' ? ' open' : ''}><summary>${esc(g.title)} <small>${g.rows.length}</small></summary>${table(g.rows)}</details>`;
  }
  $('props-body').innerHTML = html;
}

$('props-close').addEventListener('click', () => selectElement(null));
$('props-handle').addEventListener('click', () => $('props').classList.toggle('expanded'));

// trascinamento della maniglia per espandere / ridurre
{
  let y0 = 0;
  const h = $('props-handle');
  h.addEventListener('touchstart', (e) => (y0 = e.touches[0].clientY), { passive: true });
  h.addEventListener('touchend', (e) => {
    const dy = e.changedTouches[0].clientY - y0;
    if (dy < -30) $('props').classList.add('expanded');
    else if (dy > 30) {
      if ($('props').classList.contains('expanded')) $('props').classList.remove('expanded');
      else selectElement(null);
    }
  });
}

document.querySelector('.props-actions')!.addEventListener('click', async (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>('[data-sel]')?.dataset.sel;
  const id = viewer.selection;
  if (!act || id == null) return;
  switch (act) {
    case 'fit':
      viewer.fitSelection();
      break;
    case 'isolate':
      viewer.isolate([id]);
      viewer.fitElement(id);
      syncCategoryChecks();
      syncTreeEyes();
      toast('Elemento isolato · "Mostra" per tornare a tutto');
      break;
    case 'hide':
      viewer.hide([id]);
      selectElement(null);
      syncCategoryChecks();
      syncTreeEyes();
      break;
    case 'copy': {
      const guid = currentProps?.attributes.find(([k]) => k === 'GlobalId')?.[1];
      if (guid) {
        try {
          await navigator.clipboard.writeText(guid);
          toast('GUID copiato');
        } catch {
          toast(guid, 5000);
        }
      }
      break;
    }
  }
});

/* ------------------------------------------------------------------ */
/* Categorie                                                           */
/* ------------------------------------------------------------------ */

function buildCategories() {
  const list = $('cat-list');
  if (!model) return;
  const cats = Object.entries(model.categories).sort((a, b) => a[0].localeCompare(b[0]));
  list.innerHTML = cats
    .map(
      ([name, ids]) => `<label class="cat-row">
        <input type="checkbox" data-cat="${esc(name)}" checked />
        <span>${esc(name.replace(/^Ifc/, ''))}</span>
        <small>${ids.length}</small>
      </label>`,
    )
    .join('');
}

function syncCategoryChecks() {
  if (!model) return;
  $('cat-list')
    .querySelectorAll<HTMLInputElement>('input[data-cat]')
    .forEach((cb) => {
      const ids = model!.categories[cb.dataset.cat!] ?? [];
      const hidden = ids.filter((id) => viewer.isHidden(id)).length;
      cb.checked = hidden < ids.length;
      cb.indeterminate = hidden > 0 && hidden < ids.length;
    });
}

$('cat-list').addEventListener('change', (e) => {
  const cb = e.target as HTMLInputElement;
  if (!model || !cb.dataset.cat) return;
  const ids = model.categories[cb.dataset.cat] ?? [];
  if (cb.checked) viewer.show(ids);
  else viewer.hide(ids);
  syncTreeEyes();
});
$('cat-all').addEventListener('click', () => {
  viewer.showAll();
  syncCategoryChecks();
  syncTreeEyes();
});
$('cat-none').addEventListener('click', () => {
  if (!model) return;
  viewer.hide(Object.values(model.categories).flat());
  syncCategoryChecks();
  syncTreeEyes();
});

/* ------------------------------------------------------------------ */
/* Albero spaziale                                                     */
/* ------------------------------------------------------------------ */

const nodeIndex = new Map<number, TreeNode>();
const flatNodes: TreeNode[] = [];

function descendantsWithGeometry(n: TreeNode, out: number[] = []) {
  if (viewer.hasGeometry(n.id)) out.push(n.id);
  for (const c of n.c) descendantsWithGeometry(c, out);
  return out;
}

function rowHtml(n: TreeNode, depth: number) {
  const hasKids = n.c.length > 0;
  const geo = descendantsWithGeometry(n);
  const eye = geo.length
    ? `<button class="tree-eye" aria-label="Mostra/nascondi">${geo.every((id) => viewer.isHidden(id)) ? icons.eyeOff : icons.eye}</button>`
    : '';
  return `<div class="tree-node" data-id="${n.id}">
    <div class="tree-row" style="--d:${depth}">
      <button class="tree-caret ${hasKids ? '' : 'leaf'}" aria-label="Espandi">${hasKids ? icons.chevron : ''}</button>
      <button class="tree-label"><span>${esc(n.n || n.t)}</span><small>${esc(n.t)}${hasKids ? ` · ${n.c.length}` : ''}</small></button>
      ${eye}
    </div>
    <div class="tree-children"></div>
  </div>`;
}

function buildTree() {
  nodeIndex.clear();
  flatNodes.length = 0;
  const host = $('tree');
  host.innerHTML = '';
  $<HTMLInputElement>('tree-search').value = '';
  if (!model?.tree) return;
  const index = (n: TreeNode) => {
    nodeIndex.set(n.id, n);
    flatNodes.push(n);
    n.c.forEach(index);
  };
  index(model.tree);
  host.innerHTML = rowHtml(model.tree, 0);
  // espandi automaticamente fino ai piani
  const autoExpand = (el: HTMLElement, depth: number) => {
    const n = nodeIndex.get(+el.dataset.id!)!;
    if (depth > 3 || /Storey|Space|Element/i.test(n.t)) return;
    expand(el, depth);
    el.querySelectorAll<HTMLElement>(':scope > .tree-children > .tree-node').forEach((c) => autoExpand(c, depth + 1));
  };
  autoExpand(host.firstElementChild as HTMLElement, 0);
}

function expand(el: HTMLElement, depth: number) {
  const n = nodeIndex.get(+el.dataset.id!)!;
  const kids = el.querySelector<HTMLElement>(':scope > .tree-children')!;
  if (el.classList.contains('open')) {
    el.classList.remove('open');
    kids.innerHTML = '';
    return;
  }
  el.classList.add('open');
  const sorted = [...n.c].sort((a, b) => (a.t + a.n).localeCompare(b.t + b.n, 'it'));
  kids.innerHTML = sorted.map((c) => rowHtml(c, depth + 1)).join('');
}

function depthOf(el: HTMLElement) {
  return +(getComputedStyle(el.querySelector('.tree-row')!).getPropertyValue('--d') || 0);
}

function syncTreeEyes() {
  $('tree')
    .querySelectorAll<HTMLElement>('.tree-node')
    .forEach((el) => {
      const n = nodeIndex.get(+el.dataset.id!);
      const eye = el.querySelector(':scope > .tree-row > .tree-eye');
      if (!n || !eye) return;
      const geo = descendantsWithGeometry(n);
      eye.innerHTML = geo.every((id) => viewer.isHidden(id)) ? icons.eyeOff : icons.eye;
    });
}

function highlightTreeRow(id: number | null) {
  $('tree')
    .querySelectorAll('.tree-row.sel')
    .forEach((r) => r.classList.remove('sel'));
  if (id == null) return;
  $('tree')
    .querySelectorAll(`.tree-node[data-id="${id}"] > .tree-row`)
    .forEach((r) => r.classList.add('sel'));
}

$('tree').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const el = t.closest<HTMLElement>('.tree-node');
  if (!el) return;
  const id = +el.dataset.id!;
  const n = nodeIndex.get(id);
  if (!n) return;
  if (t.closest('.tree-caret')) {
    if (n.c.length) expand(el, depthOf(el));
    return;
  }
  if (t.closest('.tree-eye')) {
    const geo = descendantsWithGeometry(n);
    if (geo.every((g) => viewer.isHidden(g))) viewer.show(geo);
    else viewer.hide(geo);
    syncTreeEyes();
    syncCategoryChecks();
    return;
  }
  if (t.closest('.tree-label')) {
    if (viewer.hasGeometry(id)) {
      if (viewer.isHidden(id)) viewer.show([id]);
      selectElement(id);
      viewer.fitElement(id);
      closePanels();
    } else if (n.c.length) {
      // contenitore (piano, edificio…): isola il contenuto
      const geo = descendantsWithGeometry(n);
      if (geo.length) {
        viewer.isolate(geo);
        viewer.fitAll();
        syncCategoryChecks();
        syncTreeEyes();
        toast(`Isolato: ${n.n || n.t} · "Mostra" per tornare a tutto`);
        closePanels();
      } else expand(el, depthOf(el));
    }
  }
});

let searchTimer = 0;
$<HTMLInputElement>('tree-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    const q = (e.target as HTMLInputElement).value.trim().toLowerCase();
    const host = $('tree');
    if (!model?.tree) return;
    if (!q) {
      buildTree();
      return;
    }
    const hits = flatNodes.filter((n) => n.n.toLowerCase().includes(q) || n.t.toLowerCase().includes(q));
    const shown = hits.slice(0, 300);
    host.innerHTML =
      shown.map((n) => rowHtml({ ...n, c: [] }, 0)).join('') +
      (hits.length > shown.length ? `<p class="muted pad">Altri ${hits.length - shown.length} risultati: affina la ricerca.</p>` : '') +
      (hits.length === 0 ? '<p class="muted pad">Nessun risultato.</p>' : '');
    // nella ricerca i nodi trovati devono comunque agire sul sottoalbero completo
    host.querySelectorAll<HTMLElement>('.tree-node').forEach((el) => {
      const full = nodeIndex.get(+el.dataset.id!);
      if (full && full.c.length) el.querySelector('.tree-caret')?.classList.add('leaf');
    });
  }, 150);
});

/* ------------------------------------------------------------------ */
/* PWA                                                                 */
/* ------------------------------------------------------------------ */

registerSW({
  immediate: true,
  onOfflineReady() {
    toast('Pronta per l\'uso offline');
  },
});

const standalone =
  (navigator as any).standalone === true || window.matchMedia('(display-mode: standalone)').matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
$('install-hint').textContent = standalone
  ? ''
  : isIOS
    ? 'Per installarla: in Safari tocca Condividi → "Aggiungi alla schermata Home".'
    : 'Puoi installarla come app dal menu del browser.';
