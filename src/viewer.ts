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

  pick(clientX: number, clientY: number): PickResult | null {
    if (!this.meshes.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.meshes, false);
    for (const h of hits) {
      if (this.sectionOn && this.sectionPlane.distanceToPoint(h.point) < 0) continue;
      const mesh = h.object as THREE.Mesh;
      const ids = mesh.geometry.getAttribute('expressID') as THREE.BufferAttribute;
      const id = ids.getX(h.face!.a);
      if (this.hidden.has(id)) continue;
      // in modalità raggi-x preferisci comunque il primo elemento visibile
      const point = this.snap(h, mesh, clientX, clientY, rect);
      return { id, point };
    }
    return null;
  }

  /** Aggancio al vertice più vicino del triangolo colpito, se entro 18px. */
  private snap(h: THREE.Intersection, mesh: THREE.Mesh, cx: number, cy: number, rect: DOMRect) {
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    let best = h.point.clone();
    let bestD = 18;
    for (const k of [h.face!.a, h.face!.b, h.face!.c]) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, k);
      const s = v.clone().project(this.camera);
      const sx = rect.left + ((s.x + 1) / 2) * rect.width;
      const sy = rect.top + ((1 - s.y) / 2) * rect.height;
      const d = Math.hypot(sx - cx, sy - cy);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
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

  addMeasurePoint(p: THREE.Vector3): number | null {
    const last = this.measures[this.measures.length - 1];
    let dist: number | null = null;
    if (last && !last.b) {
      last.b = p.clone();
      const g = new THREE.BufferGeometry().setFromPoints([last.a, last.b]);
      last.line = new THREE.Line(g, this.lineMat);
      last.line.renderOrder = 10;
      this.measureGroup.add(last.line);
      dist = last.a.distanceTo(last.b);
      last.label.textContent = `${dist.toLocaleString('it-IT', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} m`;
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
    return dist;
  }

  clearMeasures() {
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
