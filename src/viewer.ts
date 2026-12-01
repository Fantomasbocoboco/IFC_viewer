import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import type { LoadedModel } from './types';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

interface Range {
  b: number;
  v0: number;
  vn: number;
  i0: number;
  in: number;
}

export type SectionAxis = 'x' | 'y' | 'z';

export type SnapKind = 'vertex' | 'midpoint' | 'edge' | 'face';

export interface SnapResult {
  point: THREE.Vector3;
  kind: SnapKind;
  id: number;
  /** posizione sullo schermo, relativa al canvas */
  x: number;
  y: number;
}

/** raggio di aggancio in pixel CSS */
const SNAP_PX = { vertex: 26, midpoint: 22, edge: 16 };

export interface PickResult {
  id: number;
  point: THREE.Vector3;
}

interface Measure {
  a: THREE.Vector3;
  b: THREE.Vector3 | null;
  line: THREE.Line | null;
  label: HTMLDivElement;
}

const SELECT_COLOR = 0x2f7bff;

export interface MeasureInfo {
  dist: number;
  vertical: number;
  horizontal: number;
}

const SNAP_LABEL: Record<SnapKind, string> = {
  vertex: 'Vertice',
  midpoint: 'Punto medio',
  edge: 'Spigolo',
  face: 'Superficie',
};

export const fmtM = (v: number) =>
  `${v.toLocaleString('it-IT', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} m`;

/** Patch dei materiali: un attributo per vertice "aVis" (0/1) nasconde gli elementi. */
function withVisibility<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aVis;\nvarying float vVis;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvVis = aVis;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vVis;')
      .replace('void main() {', 'void main() {\n  if (vVis < 0.5) discard;');
  };
  mat.customProgramCacheKey = () => 'vis';
  return mat;
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private root = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private materials: THREE.Material[] = [];
  private ranges = new Map<number, Range[]>();
  private edgeCache = new Map<number, Float32Array>();
  private hidden = new Set<number>();
  private selected: number | null = null;
  private highlight: THREE.Mesh | null = null;
  private highlightMat: THREE.MeshLambertMaterial;
  private dirLight: THREE.DirectionalLight;
  private needsRender = true;
  private modelBox = new THREE.Box3();
  private raycaster = new THREE.Raycaster();
  private xray = false;

  // sezione
  readonly sectionPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private sectionOn = false;
  private sectionAxis: SectionAxis = 'y';
  private sectionFlip = false;

  // misure
  private measures: Measure[] = [];
  private measureGroup = new THREE.Group();
  private markerMat: THREE.PointsMaterial;
  private lineMat: THREE.LineBasicMaterial;
  private labelLayer: HTMLElement;
  private markers: THREE.Points;
  private previewLine: THREE.Line;
  private previewLabel: HTMLDivElement;
  private snapMarker: HTMLDivElement;
  private aimCross: HTMLDivElement;

  constructor(private container: HTMLElement, labelLayer: HTMLElement) {
    this.labelLayer = labelLayer;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 5000);
    this.camera.position.set(20, 15, 20);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.addEventListener('change', () => this.requestRender());

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
    this.dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
    this.camera.add(this.dirLight);
    this.dirLight.position.set(0.5, 1, 0.8);
    this.scene.add(this.camera);
    this.scene.add(this.root);
    this.scene.add(this.measureGroup);

    this.highlightMat = withVisibility(
      new THREE.MeshLambertMaterial({
        color: SELECT_COLOR,
        emissive: SELECT_COLOR,
        emissiveIntensity: 0.25,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
      }),
    );

    this.markerMat = new THREE.PointsMaterial({
      color: 0xff3b30,
      size: 10,
      sizeAttenuation: false,
      depthTest: false,
    });
    this.lineMat = new THREE.LineBasicMaterial({ color: 0xff3b30, depthTest: false });
    this.markers = new THREE.Points(new THREE.BufferGeometry(), this.markerMat);
    this.markers.renderOrder = 10;
    this.measureGroup.add(this.markers);

    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.previewLine = new THREE.Line(
      pg,
      new THREE.LineDashedMaterial({ color: 0xff3b30, dashSize: 0.08, gapSize: 0.06, depthTest: false }),
    );
    this.previewLine.renderOrder = 10;
    this.previewLine.visible = false;
    this.previewLine.frustumCulled = false;
    this.measureGroup.add(this.previewLine);
    const mk = (cls: string) => {
      const d = document.createElement('div');
      d.className = cls;
      d.hidden = true;
      labelLayer.appendChild(d);
      return d;
    };
    this.previewLabel = mk('measure-label preview');
    this.snapMarker = mk('snap-marker');
    this.aimCross = mk('aim-cross');

    this.raycaster.firstHitOnly = false;

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    this.loop();
  }

  /* ------------------------------------------------------------ */

  private resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() {
    this.needsRender = true;
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    const moved = this.controls.update();
    if (moved || this.needsRender) {
      this.needsRender = false;
      this.renderer.render(this.scene, this.camera);
      this.updateLabels();
    }
  };

  /* ------------------------------------------------------------ */

  clear() {
    for (const m of this.meshes) {
      m.geometry.disposeBoundsTree?.();
      m.geometry.dispose();
    }
    for (const m of this.materials) m.dispose();
    this.root.clear();
    this.meshes = [];
    this.materials = [];
    this.ranges.clear();
    this.edgeCache.clear();
    this.hidden.clear();
    this.clearHighlight();
    this.selected = null;
    this.clearMeasures();
    this.requestRender();
  }

  load(model: LoadedModel) {
    this.clear();
    for (const b of model.batches) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
      g.setAttribute('color', new THREE.BufferAttribute(b.colors, 4));
      g.setAttribute('expressID', new THREE.BufferAttribute(b.ids, 1));
      const vis = new Float32Array(b.ids.length).fill(1);
      g.setAttribute('aVis', new THREE.BufferAttribute(vis, 1));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      g.computeBoundsTree({ indirect: true });

      const mat = withVisibility(
        new THREE.MeshLambertMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
          transparent: b.transparent,
          depthWrite: !b.transparent,
        }),
      );
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData.transparent = b.transparent;
      if (b.transparent) mesh.renderOrder = 1;
      this.root.add(mesh);
      this.meshes.push(mesh);
      this.materials.push(mat);
    }

    const r = model.ranges;
    for (let i = 0; i < r.length; i += 6) {
      const id = r[i];
      const list = this.ranges.get(id) ?? [];
      list.push({ b: r[i + 1], v0: r[i + 2], vn: r[i + 3], i0: r[i + 4], in: r[i + 5] });
      this.ranges.set(id, list);
    }

    this.modelBox.makeEmpty();
    for (const m of this.meshes) this.modelBox.union(m.geometry.boundingBox!);
    const size = this.modelBox.getSize(new THREE.Vector3()).length() || 10;
    this.camera.near = Math.max(size / 5000, 0.01);
    this.camera.far = size * 20;
    const dm = this.previewLine.material as THREE.LineDashedMaterial;
    dm.dashSize = size * 0.006;
    dm.gapSize = size * 0.004;
    this.camera.updateProjectionMatrix();

    this.applyXray();
    this.applySection();
    this.fitAll(false);
  }

  get hasModel() {
    return this.meshes.length > 0;
  }

  /* ------------------------------------------------------------ */
  /* Inquadratura                                                 */
  /* ------------------------------------------------------------ */

  private boxOf(ids: Iterable<number>): THREE.Box3 {
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const id of ids) {
      for (const r of this.ranges.get(id) ?? []) {
        const pos = this.meshes[r.b].geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let k = r.v0; k < r.v0 + r.vn; k++) {
          v.fromBufferAttribute(pos, k);
          box.expandByPoint(v);
        }
      }
    }
    return box;
  }

  private visibleIds() {
    const out: number[] = [];
    for (const id of this.ranges.keys()) if (!this.hidden.has(id)) out.push(id);
    return out;
  }

  fitAll(animate = true) {
    const ids = this.hidden.size ? this.visibleIds() : null;
    const box = ids ? this.boxOf(ids) : this.modelBox.clone();
    this.fitBox(box, animate, true);
  }

  fitSelection() {
    if (this.selected == null) return this.fitAll();
    this.fitBox(this.boxOf([this.selected]), true, false);
  }

  fitElement(id: number) {
    this.fitBox(this.boxOf([id]), true, false);
  }

  private fitBox(box: THREE.Box3, animate: boolean, iso: boolean, direction?: THREE.Vector3) {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.3);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fitH = radius / Math.sin(fov / 2);
    const fitW = radius / Math.sin(Math.atan(Math.tan(fov / 2) * this.camera.aspect));
    const dist = Math.max(fitH, fitW) * 0.95;
    let dir: THREE.Vector3;
    if (direction) dir = direction.clone().normalize();
    else if (iso) dir = new THREE.Vector3(1, 0.8, 1).normalize();
    else dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const toPos = center.clone().add(dir.multiplyScalar(dist));
    this.animateTo(toPos, center, animate);
  }

  private animateTo(pos: THREE.Vector3, target: THREE.Vector3, animate: boolean) {
    if (!animate) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.requestRender();
      return;
    }
    const p0 = this.camera.position.clone();
    const t0 = this.controls.target.clone();
    const start = performance.now();
    const dur = 450;
    const step = () => {
      const k = Math.min((performance.now() - start) / dur, 1);
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(p0, pos, e);
      this.controls.target.lerpVectors(t0, target, e);
      this.controls.update();
      this.requestRender();
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  setView(view: 'top' | 'front' | 'side' | 'iso') {
    const box = this.hidden.size ? this.boxOf(this.visibleIds()) : this.modelBox.clone();
    const dirs = {
      top: new THREE.Vector3(0, 1, 0.0001),
      front: new THREE.Vector3(0, 0, 1),
      side: new THREE.Vector3(1, 0, 0),
      iso: new THREE.Vector3(1, 0.8, 1),
    };
    this.fitBox(box, true, false, dirs[view]);
  }

  /* ------------------------------------------------------------ */
  /* Selezione                                                    */
  /* ------------------------------------------------------------ */

  private ndc(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** Primo elemento visibile (non nascosto né tagliato dalla sezione) lungo il raggio corrente. */
  private firstVisibleHit(): { id: number; point: THREE.Vector3; distance: number } | null {
    const hits = this.raycaster.intersectObjects(this.meshes, false);
    for (const h of hits) {
      if (this.sectionOn && this.sectionPlane.distanceToPoint(h.point) < 0) continue;
      const mesh = h.object as THREE.Mesh;
      const ids = mesh.geometry.getAttribute('expressID') as THREE.BufferAttribute;
      const id = ids.getX(h.face!.a);
      if (this.hidden.has(id)) continue;
      return { id, point: h.point.clone(), distance: h.distance };
    }
    return null;
  }

  pick(clientX: number, clientY: number): PickResult | null {
    if (!this.meshes.length) return null;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const h = this.firstVisibleHit();
    return h ? { id: h.id, point: h.point } : null;
  }

  /* ------------------------------------------------------------ */
  /* Aggancio (snap)                                              */
  /* ------------------------------------------------------------ */

  /** Spigoli "veri" di un elemento (esclude le diagonali della triangolazione), in coppie di punti. */
  private elementEdges(id: number): Float32Array {
    const cached = this.edgeCache.get(id);
    if (cached) {
      // LRU: rimetti in fondo
      this.edgeCache.delete(id);
      this.edgeCache.set(id, cached);
      return cached;
    }
    const parts = this.ranges.get(id) ?? [];
    let nv = 0, ni = 0;
    for (const r of parts) {
      nv += r.vn;
      ni += r.in;
    }
    const pos = new Float32Array(nv * 3);
    const idx = new Uint32Array(ni);
    let vo = 0, io = 0;
    for (const r of parts) {
      const g = this.meshes[r.b].geometry;
      const P = (g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
      const I = g.getIndex()!.array as Uint32Array;
      pos.set(P.subarray(r.v0 * 3, (r.v0 + r.vn) * 3), vo * 3);
      for (let k = 0; k < r.in; k++) idx[io + k] = I[r.i0 + k] - r.v0 + vo;
      vo += r.vn;
      io += r.in;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const edges = new THREE.EdgesGeometry(g, 20);
    const out = (edges.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    g.dispose();
    edges.dispose();
    this.edgeCache.set(id, out);
    if (this.edgeCache.size > 300) this.edgeCache.delete(this.edgeCache.keys().next().value!);
    return out;
  }

  private toScreen(v: THREE.Vector3, rect: DOMRect) {
    const s = v.clone().project(this.camera);
    return {
      x: rect.left + ((s.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - s.y) / 2) * rect.height,
      behind: s.z > 1 || s.z < -1,
    };
  }

  /** True se il punto è nascosto da altra geometria visibile (rispetto alla camera). */
  private occluded(p: THREE.Vector3) {
    if (this.xray) return false;
    const origin = this.camera.position;
    const dir = p.clone().sub(origin);
    const dist = dir.length();
    this.raycaster.set(origin, dir.normalize());
    const h = this.firstVisibleHit();
    const tol = Math.max(dist * 0.003, 0.004);
    return !!h && h.distance < dist - tol;
  }

  /**
   * Trova il punto di misura sotto il dito con aggancio a:
   * vertici > punti medi degli spigoli > spigoli > superficie.
   */
  snap(clientX: number, clientY: number): SnapResult | null {
    if (!this.meshes.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const ray = this.raycaster.ray.clone();
    const main = this.firstVisibleHit();

    // elementi vicini al dito: raggi aggiuntivi su una piccola corona
    const ids = new Set<number>();
    if (main) ids.add(main.id);
    for (let k = 0; k < 8 && ids.size < 5; k++) {
      const a = (k / 8) * Math.PI * 2;
      this.raycaster.setFromCamera(this.ndc(clientX + Math.cos(a) * SNAP_PX.vertex, clientY + Math.sin(a) * SNAP_PX.vertex), this.camera);
      const h = this.firstVisibleHit();
      if (h) ids.add(h.id);
    }
    if (!ids.size) return null;

    type Cand = { p: THREE.Vector3; kind: SnapKind; d: number; id: number };
    const cands: Cand[] = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3();
    const onRay = new THREE.Vector3(), onSeg = new THREE.Vector3();
    const clipped = (p: THREE.Vector3) => this.sectionOn && this.sectionPlane.distanceToPoint(p) < -1e-4;
    const consider = (p: THREE.Vector3, kind: SnapKind, id: number) => {
      if (clipped(p)) return;
      const s = this.toScreen(p, rect);
      if (s.behind) return;
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d <= SNAP_PX[kind as 'vertex' | 'midpoint' | 'edge']) cands.push({ p: p.clone(), kind, d, id });
    };
    for (const id of ids) {
      const e = this.elementEdges(id);
      for (let i = 0; i < e.length; i += 6) {
        a.set(e[i], e[i + 1], e[i + 2]);
        b.set(e[i + 3], e[i + 4], e[i + 5]);
        consider(a, 'vertex', id);
        consider(b, 'vertex', id);
        consider(m.addVectors(a, b).multiplyScalar(0.5), 'midpoint', id);
        ray.distanceSqToSegment(a, b, onRay, onSeg);
        consider(onSeg, 'edge', id);
      }
    }
    const rank: Record<SnapKind, number> = { vertex: 0, midpoint: 1, edge: 2, face: 3 };
    cands.sort((x, y) => rank[x.kind] - rank[y.kind] || x.d - y.d);
    // elimina doppioni (stesso vertice condiviso da più spigoli)
    const tested: THREE.Vector3[] = [];
    let checks = 0;
    for (const c of cands) {
      if (tested.some((t) => t.distanceToSquared(c.p) < 1e-8)) continue;
      tested.push(c.p);
      if (++checks > 12) break;
      if (!this.occluded(c.p)) {
        const s = this.toScreen(c.p, rect);
        return { point: c.p, kind: c.kind, id: c.id, x: s.x - rect.left, y: s.y - rect.top };
      }
    }
    if (!main) return null;
    const s = this.toScreen(main.point, rect);
    return { point: main.point, kind: 'face', id: main.id, x: s.x - rect.left, y: s.y - rect.top };
  }

  select(id: number | null) {
    this.selected = id;
    this.clearHighlight();
    if (id != null && this.ranges.has(id)) {
      const parts = this.ranges.get(id)!;
      let nv = 0, ni = 0;
      for (const r of parts) {
        nv += r.vn;
        ni += r.in;
      }
      const pos = new Float32Array(nv * 3);
      const nor = new Float32Array(nv * 3);
      const idx = new Uint32Array(ni);
      let vo = 0, io = 0;
      for (const r of parts) {
        const g = this.meshes[r.b].geometry;
        const P = (g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
        const N = (g.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
        const I = g.getIndex()!.array as Uint32Array;
        pos.set(P.subarray(r.v0 * 3, (r.v0 + r.vn) * 3), vo * 3);
        nor.set(N.subarray(r.v0 * 3, (r.v0 + r.vn) * 3), vo * 3);
        for (let k = 0; k < r.in; k++) idx[io + k] = I[r.i0 + k] - r.v0 + vo;
        vo += r.vn;
        io += r.in;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('aVis', new THREE.BufferAttribute(new Float32Array(nv).fill(1), 1));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      this.highlight = new THREE.Mesh(g, this.highlightMat);
      this.highlight.renderOrder = 5;
      this.scene.add(this.highlight);
    }
    this.requestRender();
  }

  get selection() {
    return this.selected;
  }

  private clearHighlight() {
    if (this.highlight) {
      this.scene.remove(this.highlight);
      this.highlight.geometry.dispose();
      this.highlight = null;
    }
  }

  /* ------------------------------------------------------------ */
  /* Visibilità                                                   */
  /* ------------------------------------------------------------ */

  private applyVisibility() {
    for (const m of this.meshes) {
      const a = m.geometry.getAttribute('aVis') as THREE.BufferAttribute;
      (a.array as Float32Array).fill(1);
    }
    for (const id of this.hidden) {
      for (const r of this.ranges.get(id) ?? []) {
        const a = this.meshes[r.b].geometry.getAttribute('aVis') as THREE.BufferAttribute;
        (a.array as Float32Array).fill(0, r.v0, r.v0 + r.vn);
      }
    }
    for (const m of this.meshes) (m.geometry.getAttribute('aVis') as THREE.BufferAttribute).needsUpdate = true;
    if (this.selected != null && this.hidden.has(this.selected)) this.select(null);
    this.requestRender();
  }

  hide(ids: Iterable<number>) {
    for (const id of ids) this.hidden.add(id);
    this.applyVisibility();
  }

  show(ids: Iterable<number>) {
    for (const id of ids) this.hidden.delete(id);
    this.applyVisibility();
  }

  isolate(ids: Iterable<number>) {
    const keep = new Set(ids);
    this.hidden.clear();
    for (const id of this.ranges.keys()) if (!keep.has(id)) this.hidden.add(id);
    this.applyVisibility();
  }

  showAll() {
    this.hidden.clear();
    this.applyVisibility();
  }

  isHidden(id: number) {
    return this.hidden.has(id);
  }

  get hiddenCount() {
    return this.hidden.size;
  }

  hasGeometry(id: number) {
    return this.ranges.has(id);
  }

  /* ------------------------------------------------------------ */
  /* Raggi X                                                      */
  /* ------------------------------------------------------------ */

  setXray(on: boolean) {
    this.xray = on;
    this.applyXray();
  }

  get xrayOn() {
    return this.xray;
  }

  private applyXray() {
    for (const m of this.meshes) {
      const mat = m.material as THREE.MeshLambertMaterial;
      const t = m.userData.transparent as boolean;
      mat.transparent = this.xray || t;
      mat.opacity = this.xray ? 0.12 : 1;
      mat.depthWrite = !this.xray && !t;
      mat.needsUpdate = true;
    }
    this.requestRender();
  }

  /* ------------------------------------------------------------ */
  /* Sezione                                                      */
  /* ------------------------------------------------------------ */

  get bounds() {
    return this.modelBox;
  }

  setSection(on: boolean, axis?: SectionAxis, t?: number, flip?: boolean) {
    this.sectionOn = on;
    if (axis) this.sectionAxis = axis;
    if (flip !== undefined) this.sectionFlip = flip;
    if (t !== undefined) {
      const min = this.modelBox.min, max = this.modelBox.max;
      const a = this.sectionAxis;
      const pos = min[a] + (max[a] - min[a]) * t;
      const n = new THREE.Vector3();
      n[a] = this.sectionFlip ? 1 : -1;
      this.sectionPlane.normal.copy(n);
      this.sectionPlane.constant = this.sectionFlip ? -pos : pos;
    }
    this.applySection();
  }

  private applySection() {
    const planes = this.sectionOn ? [this.sectionPlane] : [];
    for (const m of [...this.materials, this.highlightMat]) {
      m.clippingPlanes = planes;
      m.needsUpdate = true;
    }
    this.requestRender();
  }

  /* ------------------------------------------------------------ */
  /* Misure                                                       */
  /* ------------------------------------------------------------ */

  /** Risultato di una misura: distanza totale e componenti (asse verticale = Y). */
  static measureInfo(a: THREE.Vector3, b: THREE.Vector3): MeasureInfo {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    return { dist: Math.hypot(dx, dy, dz), vertical: Math.abs(dy), horizontal: Math.hypot(dx, dz) };
  }

  addMeasurePoint(p: THREE.Vector3): MeasureInfo | null {
    this.setMeasurePreview(null);
    const last = this.measures[this.measures.length - 1];
    let info: MeasureInfo | null = null;
    if (last && !last.b) {
      last.b = p.clone();
      const g = new THREE.BufferGeometry().setFromPoints([last.a, last.b]);
      last.line = new THREE.Line(g, this.lineMat);
      last.line.renderOrder = 10;
      this.measureGroup.add(last.line);
      info = Viewer.measureInfo(last.a, last.b);
      last.label.textContent = fmtM(info.dist);
      last.label.hidden = false;
    } else {
      const label = document.createElement('div');
      label.className = 'measure-label';
      label.hidden = true;
      this.labelLayer.appendChild(label);
      this.measures.push({ a: p.clone(), b: null, line: null, label });
    }
    this.updateMarkers();
    this.requestRender();
    return info;
  }

  /** Primo punto della misura in corso, se c'è. */
  get pendingMeasurePoint(): THREE.Vector3 | null {
    const last = this.measures[this.measures.length - 1];
    return last && !last.b ? last.a : null;
  }

  /**
   * Anteprima durante la mira: indicatore di aggancio, elastico dal primo punto
   * e distanza provvisoria. null la rimuove.
   */
  setMeasurePreview(snap: SnapResult | null, aim?: { x: number; y: number }) {
    const marker = this.snapMarker;
    if (!snap) {
      marker.hidden = true;
      this.previewLabel.hidden = true;
      this.aimCross.hidden = true;
      this.previewLine.visible = false;
      this.requestRender();
      return;
    }
    marker.hidden = false;
    marker.className = `snap-marker ${snap.kind}`;
    marker.style.transform = `translate(${snap.x}px, ${snap.y}px)`;
    marker.dataset.label = SNAP_LABEL[snap.kind];
    if (aim) {
      this.aimCross.hidden = false;
      this.aimCross.style.transform = `translate(${aim.x}px, ${aim.y}px)`;
    } else this.aimCross.hidden = true;
    const start = this.pendingMeasurePoint;
    if (start) {
      const pos = this.previewLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, start.x, start.y, start.z);
      pos.setXYZ(1, snap.point.x, snap.point.y, snap.point.z);
      pos.needsUpdate = true;
      this.previewLine.geometry.computeBoundingSphere();
      this.previewLine.computeLineDistances();
      this.previewLine.visible = true;
      const info = Viewer.measureInfo(start, snap.point);
      this.previewLabel.hidden = false;
      this.previewLabel.textContent = fmtM(info.dist);
      const mid = start.clone().add(snap.point).multiplyScalar(0.5).project(this.camera);
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.previewLabel.style.transform = `translate(${((mid.x + 1) / 2) * rect.width}px, ${((1 - mid.y) / 2) * rect.height}px) translate(-50%, -50%)`;
    } else {
      this.previewLine.visible = false;
      this.previewLabel.hidden = true;
    }
    this.requestRender();
  }

  clearMeasures() {
    this.setMeasurePreview(null);
    for (const m of this.measures) {
      m.label.remove();
      if (m.line) {
        this.measureGroup.remove(m.line);
        m.line.geometry.dispose();
      }
    }
    this.measures = [];
    this.updateMarkers();
    this.requestRender();
  }

  /** Annulla l'ultimo punto o l'ultima misura. */
  undoMeasure() {
    this.setMeasurePreview(null);
    const last = this.measures[this.measures.length - 1];
    if (!last) return;
    if (last.b) {
      last.b = null;
      if (last.line) {
        this.measureGroup.remove(last.line);
        last.line.geometry.dispose();
        last.line = null;
      }
      last.label.hidden = true;
    } else {
      last.label.remove();
      this.measures.pop();
    }
    this.updateMarkers();
    this.requestRender();
  }

  get measureCount() {
    return this.measures.length;
  }

  private updateMarkers() {
    const pts: THREE.Vector3[] = [];
    for (const m of this.measures) {
      pts.push(m.a);
      if (m.b) pts.push(m.b);
    }
    this.markers.geometry.dispose();
    this.markers.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }

  private updateLabels() {
    if (!this.measures.length) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    for (const m of this.measures) {
      if (!m.b) continue;
      v.copy(m.a).add(m.b).multiplyScalar(0.5).project(this.camera);
      const behind = v.z > 1;
      m.label.style.display = behind ? 'none' : '';
      m.label.style.transform = `translate(${((v.x + 1) / 2) * rect.width}px, ${((1 - v.y) / 2) * rect.height}px) translate(-50%, -50%)`;
    }
  }
}
