import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as L from './logic.js?v=5'; // bump ?v= in index.html and here on each release so iPads don't mix old and new files

const PH = 0.4, STUD_R = 0.3, STUD_H = 0.17, DROP = 6;
const $ = s => document.querySelector(s);
const show = (el, on) => el.classList.toggle('hidden', !on);

// ---------- storage ----------
const STORE = 'brickBuilder.v1';
let data = { builds: [], parts: [], colors: [] };
try {
  const raw = localStorage.getItem(STORE);
  if (raw) data = { ...data, ...JSON.parse(raw) };
} catch {
  // keep the unreadable copy so a later save can't overwrite it without a trace
  try { localStorage.setItem(STORE + '.broken.' + Date.now(), localStorage.getItem(STORE)); } catch {}
  setTimeout(() => warn('저장된 데이터를 읽지 못했어요. 백업 불러오기로 복구해 주세요.'));
}
function persist() {
  try { localStorage.setItem(STORE, JSON.stringify(data)); return true; }
  catch { warn('저장 공간이 부족해서 저장하지 못했어요! 홈에서 "백업 내보내기"를 꼭 해 주세요.'); return false; }
}
function warn(msg) { $('#warn span').textContent = msg; show($('#warn'), true); }
$('#warnClose').onclick = () => show($('#warn'), false);

const builtin = new Map(L.BUILTIN_PARTS.map(p => [p.id, p]));
const getPart = id => builtin.get(id) || data.parts.find(p => p.id === id);
const allColors = () => [...L.COLORS, ...data.colors];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- three.js ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const view = $('#view');
view.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#eef2f6');
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
function addLights(s) {
  s.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.8));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(10, 20, 14);
  s.add(sun);
}
addLights(scene);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.48;
controls.minDistance = 4; controls.maxDistance = 120;
const world = new THREE.Group();
scene.add(world);

const studGeo = new THREE.CylinderGeometry(STUD_R, STUD_R, STUD_H, 16);
const geoCache = new Map();
function partGeometry(part) {
  const h = L.heightOf(part) * PH, { w, d, kind } = part;
  const k = `${kind}-${w}-${d}-${h}`;
  if (geoCache.has(k)) return geoCache.get(k);
  let geo;
  if (kind === 'box') {
    geo = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2); // keeps material groups for the photo sides
  } else {
    let body;
    if (kind === 'slope') {
      const v = (a, b) => new THREE.Vector2(a, b);
      // profile in (z, y): flat top-back row, 45°-ish face down to a small front lip
      body = new THREE.ExtrudeGeometry(new THREE.Shape([v(0, 0), v(d, 0), v(d, 0.12), v(1, h), v(0, h)]), { depth: w, bevelEnabled: false });
      body.rotateY(-Math.PI / 2).translate(w, 0, 0);
    } else body = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2);
    const list = [body.index ? body.toNonIndexed() : body];
    if (kind !== 'tile') {
      for (let x = 0; x < w; x++) for (let z = 0; z < (kind === 'slope' ? 1 : d); z++) {
        list.push(studGeo.clone().translate(x + 0.5, h + STUD_H / 2, z + 0.5).toNonIndexed());
      }
    }
    geo = mergeGeometries(list);
  }
  const out = { geo, edges: new THREE.EdgesGeometry(geo, 25) };
  geoCache.set(k, out);
  return out;
}

const matCache = new Map();
function colorMat(hex) {
  if (!matCache.has(hex)) matCache.set(hex, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.45 }));
  return matCache.get(hex);
}
const lineMat = new THREE.LineBasicMaterial({ color: 0x1b2430, transparent: true, opacity: 0.5 });
function partMaterial(part, color) {
  if (part.kind !== 'box' || !part.photo) return colorMat(color);
  // shortcut: the same photo is stretched on all four sides; fine for thumbnails, upgrade to per-side photos if needed
  const k = 'photo:' + part.photo;
  if (!matCache.has(k)) {
    const tex = new THREE.TextureLoader().load(part.photo);
    tex.colorSpace = THREE.SRGBColorSpace;
    matCache.set(k, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }));
  }
  const m = matCache.get(k), c = colorMat(color);
  return [m, m, c, c, m, m];
}
function placeObj(o, b, part) {
  o.rotation.y = b.rot ? Math.PI / 2 : 0;
  o.position.set(b.x, b.y * PH, b.z + (b.rot ? part.w : 0));
}
function makeMesh(b, part = getPart(b.partId)) {
  const { geo, edges } = partGeometry(part);
  const m = new THREE.Mesh(geo, partMaterial(part, b.color));
  m.add(new THREE.LineSegments(edges, lineMat));
  placeObj(m, b, part);
  m.userData.brick = b;
  return m;
}

// baseplate: not part of the build steps
let base = null;
function makeBaseplate(n) {
  if (base?.n === n) return base;
  if (base) scene.remove(base.group);
  const group = new THREE.Group(), mat = new THREE.MeshStandardMaterial({ color: '#5aa35f', roughness: 0.6 });
  const top = new THREE.Mesh(new THREE.BoxGeometry(n, 0.3, n).translate(n / 2, -0.15, n / 2), mat);
  const studs = new THREE.InstancedMesh(studGeo, mat, n * n), m4 = new THREE.Matrix4();
  for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) studs.setMatrixAt(x * n + z, m4.makeTranslation(x + 0.5, STUD_H / 2, z + 0.5));
  top.userData.base = true;
  group.add(top, studs);
  scene.add(group);
  return (base = { n, group, top });
}

// ghost preview
const ghostMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.55, depthWrite: false });
const ghost = new THREE.Mesh(studGeo, ghostMat);
const ghostLines = new THREE.LineSegments(undefined, lineMat);
ghost.add(ghostLines);
ghost.visible = false;
scene.add(ghost);

// ---------- icons (separate small renderer so palette icons look like the 3D parts) ----------
let iconR, iconScene, iconCam;
const iconCache = new Map();
function partIcon(part, color) {
  if (part.kind === 'box' && part.photo) return part.photo;
  const k = `${part.kind}-${part.w}-${part.d}-${part.h}-${color}`;
  if (iconCache.has(k)) return iconCache.get(k);
  if (!iconR) {
    iconR = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    iconR.setSize(128, 128);
    iconScene = new THREE.Scene();
    addLights(iconScene);
    iconCam = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  }
  const m = makeMesh({ partId: part.id, color, x: 0, y: 0, z: 0, rot: 0 }, part);
  const h = L.heightOf(part) * PH;
  m.position.set(-part.w / 2, -h / 2, -part.d / 2);
  const r = Math.hypot(part.w, h, part.d) / 2;
  iconCam.position.set(1, 0.9, 1.3).normalize().multiplyScalar(r / Math.sin(Math.PI / 12) * 1.05);
  iconCam.lookAt(0, 0, 0);
  iconScene.add(m);
  iconR.render(iconScene, iconCam);
  iconScene.remove(m);
  const url = iconR.domElement.toDataURL();
  iconCache.set(k, url);
  return url;
}
const sizeLabel = p => p.kind === 'box' ? `${p.w}×${p.d}×${p.h}` : `${p.w}×${p.d}`;

// ---------- screens ----------
let mode = 'home';
function go(m) {
  mode = m;
  for (const s of ['home', 'editor', 'register', 'player']) show($('#' + s), s === m);
  ghost.visible = false;
  if (m === 'home') renderHome();
  resize();
}

// ---------- home ----------
function renderHome() {
  const list = $('#buildList');
  list.innerHTML = '';
  if (!data.builds.length) list.innerHTML = '<p class="hint">아직 작품이 없어요. "새로 만들기"를 눌러 시작하세요.</p>';
  for (const b of [...data.builds].sort((a, c) => c.updated - a.updated)) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<img alt=""><h3></h3><div class="hint"></div><div class="acts">
      <button class="primary" data-a="edit">이어서 만들기</button><button data-a="play">조립 보기</button>
      <button data-a="rename">이름 바꾸기</button><button class="danger" data-a="del">삭제</button></div>`;
    if (b.thumb) el.querySelector('img').src = b.thumb;
    el.querySelector('h3').textContent = b.name;
    el.querySelector('.hint').textContent = `${L.stepCount(b.bricks)}단계 · 블록 ${b.bricks.length}개`;
    el.onclick = e => {
      const a = e.target.dataset?.a;
      if (a === 'edit') openEditor(b);
      if (a === 'play') { openEditor(b); openPlayer(); }
      if (a === 'rename') {
        const n = prompt('새 이름', b.name);
        if (n?.trim()) { b.name = n.trim(); persist(); renderHome(); }
      }
      if (a === 'del' && confirm(`"${b.name}"을(를) 삭제할까요? 되돌릴 수 없어요.`)) {
        data.builds = data.builds.filter(x => x !== b); persist(); renderHome();
      }
    };
    list.append(el);
  }
}
let newSize = 32;
$('#newBtn').onclick = () => show($('#newSize'), true);
$('#newSize').onclick = e => {
  const s = e.target.dataset.size;
  if (s) { newSize = +s; $('#newSize').querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', x === e.target)); }
};
$('#newGo').onclick = () => {
  const b = { id: uid(), name: `작품 ${data.builds.length + 1}`, size: newSize, bricks: [], oneStep: true, stepClosed: false, updated: Date.now() };
  data.builds.push(b);
  persist();
  show($('#newSize'), false);
  openEditor(b);
};

$('#exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'brick-builder', version: 1, exported: new Date().toISOString(), ...data })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `블록조립-백업-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
const num = v => Number.isFinite(v);
const validBrick = b => b && typeof b.partId === 'string' && typeof b.color === 'string' && [b.x, b.y, b.z, b.step].every(num) && (b.rot === 0 || b.rot === 1);
$('#importFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let inc;
  try { inc = JSON.parse(await f.text()); } catch { return alert('백업 파일을 읽을 수 없어요.'); }
  const builds = (Array.isArray(inc.builds) ? inc.builds : []).filter(b => b && typeof b.name === 'string' && Array.isArray(b.bricks) && [16, 32].includes(b.size));
  const parts = (Array.isArray(inc.parts) ? inc.parts : []).filter(p => p && typeof p.id === 'string' && L.KIND_KO[p.kind] && [p.w, p.d, p.h].every(num));
  if (!builds.length && !parts.length) return alert('불러올 작품이나 부품이 없어요.');
  if (!confirm(`작품 ${builds.length}개, 내 부품 ${parts.length}개를 지금 데이터에 합칠까요?`)) return;
  for (const p of parts) if (!getPart(p.id)) data.parts.push(p);
  for (const c of Array.isArray(inc.colors) ? inc.colors : []) {
    if (/^#[0-9a-f]{6}$/i.test(c?.hex) && !allColors().some(x => x.hex === c.hex)) data.colors.push({ hex: c.hex, name: String(c.name || '내 색') });
  }
  for (const b of builds) {
    const dup = data.builds.some(x => x.id === b.id);
    data.builds.push({ ...b, id: dup ? uid() : b.id || uid(), name: dup ? b.name + ' (불러옴)' : b.name, bricks: b.bricks.filter(validBrick), updated: b.updated || Date.now() });
  }
  persist();
  renderHome();
};

// ---------- editor ----------
let build = null, tool = 'place', curPartId = 'brick-2x4', curColor = '#C91A09', tab = 'brick';
let undoStack = [], redoStack = [];
let pending = null, pendingOk = false, lastHit = null; // place tool: ghost waiting for 놓기 ✓
let selected = new Set(); // select tool: indices into build.bricks

function openEditor(b) {
  if (build !== b) { undoStack = []; redoStack = []; }
  build = b;
  pending = null; selected = new Set();
  makeBaseplate(b.size).group.visible = true;
  controls.enabled = true;
  $('#edName').textContent = b.name;
  $('#oneStep').checked = b.oneStep;
  go('editor');
  syncWorld();
  fitView(true);
  updateStepUI();
  renderPalette();
  resize();
}
const selHaloMat = new THREE.MeshBasicMaterial({ color: '#00b7ff', side: THREE.BackSide, transparent: true, depthWrite: false });
function syncWorld() {
  world.clear();
  world.rotation.y = 0;
  world.position.set(0, 0, 0);
  build.bricks.forEach((b, i) => {
    const part = getPart(b.partId);
    if (!part) return;
    const m = makeMesh(b, part);
    m.userData.idx = i;
    if (selected.has(i)) {
      // backface shell a fixed 0.08 thicker on every side: an outline that reads on any brick color
      const h = L.heightOf(part) * PH, t = 0.08, halo = new THREE.Mesh(partGeometry(part).geo, selHaloMat);
      halo.scale.set((part.w + 2 * t) / part.w, (h + 2 * t) / h, (part.d + 2 * t) / part.d);
      halo.position.set(-t, -t, -t);
      m.add(halo);
    }
    world.add(m);
  });
  refreshGhost();
  updateActBar();
}
function fitView(resetAngle) {
  const box = new THREE.Box3();
  for (const m of world.children) box.expandByObject(m);
  if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(build.size, 0.5, build.size));
  const c = box.getCenter(new THREE.Vector3()), r = Math.max(2, box.getBoundingSphere(new THREE.Sphere()).radius);
  const v = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(v / 2) * camera.aspect);
  const dir = camera.position.clone().sub(controls.target);
  if (resetAngle || dir.lengthSq() < 1e-6 || dir.y <= 0) dir.set(0, 0.75, 1.35);
  controls.target.copy(c);
  camera.position.copy(c).add(dir.normalize().multiplyScalar(r / Math.sin(Math.min(v, hf) / 2) * 1.15));
}
$('#fitBtn').onclick = () => fitView();

const snapshot = () => JSON.stringify({ bricks: build.bricks, oneStep: build.oneStep, stepClosed: build.stepClosed });
function commit(fn) {
  undoStack.push(snapshot());
  if (undoStack.length > 300) undoStack.shift();
  redoStack = [];
  fn();
  afterChange();
}
function afterChange() {
  build.bricks = L.compactSteps(build.bricks); // keeps order and length, so selected indices stay valid
  build.updated = Date.now();
  persist();
  syncWorld();
  updateStepUI();
}
function undoRedo(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  Object.assign(build, JSON.parse(from.pop()));
  $('#oneStep').checked = build.oneStep;
  selected = new Set();
  afterChange();
}
$('#undoBtn').onclick = () => undoRedo(undoStack, redoStack);
$('#redoBtn').onclick = () => undoRedo(redoStack, undoStack);

const lastStep = () => build.bricks.reduce((m, b) => Math.max(m, b.step), -1);
function updateStepUI() {
  const total = L.stepCount(build.bricks), last = lastStep();
  const open = !build.oneStep && build.stepClosed && total > 0;
  const n = open ? 0 : build.bricks.filter(b => b.step === last).length;
  $('#stepInfo').textContent = `${open ? total + 1 : Math.max(total, 1)}단계 · 블록 ${n}개`;
  show($('#nextStep'), !build.oneStep);
  $('#nextStep').disabled = open || !total;
  $('#secInfo').textContent = `구간 ${Math.max(1, L.sections(build.bricks).length)}개`;
  $('#autoSec').disabled = !total;
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}
$('#oneStep').onchange = e => commit(() => { build.oneStep = e.target.checked; build.stepClosed = true; });
$('#nextStep').onclick = () => commit(() => { build.stepClosed = true; });
$('#autoSec').onclick = () => commit(() => { build.bricks = L.autoSections(build.bricks); });

let toastTimer;
function toast(msg) {
  $('#toast').textContent = msg;
  show($('#toast'), true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show($('#toast'), false), 1800);
}

function setTool(t) {
  tool = t;
  pending = null;
  selected = new Set();
  document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x.dataset.tool === t));
  syncWorld();
}
$('#tools').onclick = e => { const t = e.target.closest('[data-tool]'); if (t) setTool(t.dataset.tool); };

// ----- pending ghost (place tool) -----
function refreshGhost() {
  ghost.visible = false;
  if (!pending || mode !== 'editor') return;
  const part = getPart(pending.partId);
  if (!part) { pending = null; return; }
  pendingOk = L.canPlace(build.bricks, pending, getPart, build.size);
  showGhost(pending, part, pendingOk);
}
function showGhost(c, part, ok) {
  const { geo, edges } = partGeometry(part);
  ghost.geometry = geo;
  ghostLines.geometry = edges;
  ghostMat.color.set(ok ? c.color : '#ff2a2a');
  ghostMat.opacity = ok ? 0.6 : 0.35;
  placeObj(ghost, c, part);
  ghost.visible = true;
}
function snapFor(hit, b) { // where brick-like b (partId, rot) lands for this hit
  const part = getPart(b.partId), fp = L.footprint(part, b.rot);
  let info;
  if (hit.object.userData.base) info = { onBase: true, point: hit.point };
  else {
    const hb = hit.object.userData.brick, bp = getPart(hb.partId), bf = L.footprint(bp, hb.rot);
    info = { point: hit.point, normal: hit.face.normal.clone().transformDirection(hit.object.matrixWorld),
      brick: { x: hb.x, y: hb.y, z: hb.z, w: bf.w, d: bf.d, h: L.heightOf(bp) } };
  }
  return { ...b, ...L.snapFromHit(info, fp.w, fp.d, L.heightOf(part), PH) };
}
function pendingAt(hit) {
  lastHit = hit;
  pending = snapFor(hit, { partId: curPartId, color: curColor, rot: pending?.rot || 0 });
  refreshGhost();
  updateActBar();
}
function pendingPartChanged() { // part/color picked while a ghost is waiting
  if (!pending) return;
  if (lastHit) pendingAt(lastHit);
  else { pending = { ...pending, partId: curPartId, color: curColor }; refreshGhost(); }
}
function confirmPending() {
  if (!pending || !pendingOk) return;
  const last = lastStep(), c = pending;
  const step = build.oneStep || build.stepClosed || last < 0 ? last + 1 : last;
  pending = null; lastHit = null;
  commit(() => { build.bricks.push({ ...c, step }); build.stepClosed = false; });
}

// ----- actions (shared by the floating bar and the keyboard) -----
const selIdx = () => [...selected];
function tryMove(moved, failMsg) {
  const idx = selIdx();
  if (!L.validMove(build.bricks, idx, moved, getPart, build.size)) return toast(failMsg);
  commit(() => idx.forEach((i, j) => { build.bricks[i] = moved[j]; }));
}
function layerStep(list) { return Math.min(...list.map(b => L.heightOf(getPart(b.partId)))); }
function nudge(dir) {
  const f = controls.target.clone().sub(camera.position), ax = L.viewAxes(f.x, f.z);
  const [dx, dz] = { up: ax.up, down: ax.up.map(v => -v), right: ax.right, left: ax.right.map(v => -v) }[dir] || [0, 0];
  const list = pending ? [pending] : selIdx().map(i => build.bricks[i]);
  if (!list.length) return;
  const dy = dir === 'raise' ? layerStep(list) : dir === 'lower' ? -layerStep(list) : 0;
  if (pending) { pending = L.shifted(pending, dx, dy, dz); lastHit = null; refreshGhost(); updateActBar(); return; }
  tryMove(list.map(b => L.shifted(b, dx, dy, dz)), '그쪽으로는 옮길 수 없어요');
}
function rotateAct() {
  if (pending) { pending = L.rotatedInPlace(pending); lastHit = null; refreshGhost(); updateActBar(); return; }
  if (selected.size) tryMove(selIdx().map(i => L.rotatedInPlace(build.bricks[i])), '여기서는 돌릴 수 없어요');
}
function deleteSel() {
  if (!selected.size) return;
  const drop = selected;
  selected = new Set();
  commit(() => { build.bricks = build.bricks.filter((_, i) => !drop.has(i)); });
}
function duplicateSel() {
  if (selected.size !== 1) return toast('복제는 블록 하나만 골라 주세요');
  const b = build.bricks[selIdx()[0]], fp = L.footprint(getPart(b.partId), b.rot), h = L.heightOf(getPart(b.partId));
  const tries = [[fp.w, 0, 0], [-fp.w, 0, 0], [0, 0, fp.d], [0, 0, -fp.d], [0, h, 0]].map(([dx, dy, dz]) => L.shifted(b, dx, dy, dz));
  const spot = tries.find(c => L.canPlace(build.bricks, c, getPart, build.size)) || tries[0];
  const { step, sec, ...copy } = spot;
  curPartId = b.partId; curColor = b.color;
  setTool('place');
  pending = copy; lastHit = null;
  refreshGhost();
  renderPalette();
  updateActBar();
}
function escape() {
  if (pending) { pending = null; lastHit = null; refreshGhost(); updateActBar(); }
  else if (selected.size) { selected = new Set(); syncWorld(); }
}
function updateActBar() {
  const bar = $('#actBar'), isPending = !!pending, isSel = !isPending && selected.size > 0;
  show(bar, mode === 'editor' && (isPending || isSel));
  bar.classList.toggle('pending', isPending);
  bar.classList.toggle('sel', isSel);
  $('#ghostBtns [data-act="confirm"]').disabled = !pendingOk;
  bar.querySelector('[data-act="dup"]').disabled = selected.size !== 1;
  if (isSel) {
    const s = build.bricks[selIdx()[0]].step, secBtn = bar.querySelector('[data-act="sec"]');
    const steps = [...new Set(build.bricks.map(b => b.step))].sort((a, b) => a - b);
    const on = s !== steps[0] && L.sections(build.bricks).some(x => steps[x.start] === s);
    secBtn.textContent = on ? '구간 나누기 취소' : '여기서 새 구간';
    secBtn.disabled = s === steps[0]; // the first step always starts section 1
  }
}
function toggleSec() {
  const s = build.bricks[selIdx()[0]].step;
  commit(() => { build.bricks = L.toggleSectionAt(build.bricks, s); });
  toast(`구간 ${L.sections(build.bricks).length}개`);
}
$('#ghostBtns').onclick = $('#actBar').onclick = e => {
  const a = e.target.closest('[data-act]')?.dataset.act;
  if (a === 'confirm') confirmPending();
  else if (a === 'sec') toggleSec();
  else if (a === 'cancel' || a === 'deselect') escape();
  else if (a === 'delete') deleteSel();
  else if (a === 'rotate') rotateAct();
  else if (a === 'dup') duplicateSel();
  else if (a) nudge(a);
};
addEventListener('keydown', e => {
  if (mode !== 'editor' || e.target.closest?.('input')) return;
  const k = e.key, cmd = e.metaKey || e.ctrlKey;
  if (cmd && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? undoRedo(redoStack, undoStack) : undoRedo(undoStack, redoStack); return; }
  if (cmd) return;
  const arrows = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'raise', PageDown: 'lower' };
  if (arrows[k]) { e.preventDefault(); nudge(arrows[k]); }
  else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteSel(); }
  else if (k === 'r' || k === 'R') rotateAct();
  else if (k === 'Enter') { e.preventDefault(); confirmPending(); }
  else if (k === 'Escape') escape();
});

function leaveEditor() {
  if (!build) return;
  // capture a thumbnail right after rendering (no preserveDrawingBuffer needed)
  pending = null; selected = new Set();
  syncWorld();
  renderer.render(scene, camera);
  const src = renderer.domElement, c = document.createElement('canvas');
  c.width = 320; c.height = 240;
  const s = Math.min(src.width / 4, src.height / 3);
  c.getContext('2d').drawImage(src, (src.width - 4 * s) / 2, (src.height - 3 * s) / 2, 4 * s, 3 * s, 0, 0, 320, 240);
  build.thumb = c.toDataURL('image/jpeg', 0.7);
  persist();
}
$('#edHome').onclick = () => { leaveEditor(); go('home'); };
$('#edPlay').onclick = () => { leaveEditor(); openPlayer(); };

// palette
$('#palToggle').onclick = () => {
  const c = $('#palette').classList.toggle('collapsed');
  $('#palToggle').textContent = c ? '부품 고르기 ▴' : '부품 고르기 ▾';
  resize();
};
$('#helpBtn').onclick = () => $('#helpPop').classList.toggle('hidden');
$('#helpPop').onclick = () => $('#helpPop').classList.add('hidden');
$('#palette .tabs').onclick = e => {
  if (!e.target.dataset.tab) return;
  tab = e.target.dataset.tab;
  renderPalette();
};
function partButton(p) {
  const b = document.createElement('button');
  b.className = 'part' + (p.id === curPartId ? ' on' : '');
  b.innerHTML = '<img alt=""><span></span>';
  b.querySelector('img').src = partIcon(p, p.color || curColor);
  b.querySelector('span').textContent = p.custom ? p.name : sizeLabel(p);
  b.onclick = () => {
    curPartId = p.id;
    if (p.color) curColor = p.color;
    if (tool !== 'place') setTool('place');
    pendingPartChanged();
    renderPalette();
  };
  return b;
}
function pickColor(hex) {
  curColor = hex;
  if (tool === 'select' && selected.size) {
    const idx = selIdx().filter(i => build.bricks[i].color !== hex);
    if (idx.length) commit(() => idx.forEach(i => { build.bricks[i] = { ...build.bricks[i], color: hex }; }));
  }
  pendingPartChanged();
  renderPalette();
}
function renderPalette() {
  document.querySelectorAll('#palette .tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
  const grid = $('#partGrid');
  grid.innerHTML = '';
  if (tab === 'mine') {
    const add = document.createElement('button');
    add.className = 'part wide primary';
    add.textContent = '＋ 사진으로 부품 등록';
    add.onclick = () => openRegister(null);
    grid.append(add);
    for (const p of data.parts) {
      const row = document.createElement('div');
      row.className = 'mine';
      const edit = document.createElement('button');
      edit.textContent = '편집';
      edit.onclick = () => openRegister(p);
      row.append(partButton({ ...p, custom: true }), edit);
      grid.append(row);
    }
  } else {
    const kinds = tab === 'tile' ? ['tile', 'slope'] : [tab];
    for (const p of L.BUILTIN_PARTS) if (kinds.includes(p.kind)) grid.append(partButton(p));
  }
  const row = $('#colorRow');
  row.innerHTML = '';
  for (const c of allColors()) {
    const b = document.createElement('button');
    b.className = 'chip' + (c.hex === curColor ? ' on' : '');
    b.style.background = c.hex;
    b.title = b.ariaLabel = c.name;
    b.onclick = () => pickColor(c.hex);
    row.append(b);
  }
}

// ---------- editor gestures ----------
// OrbitControls owns every edDrag (1 finger / left = rotate, 2 fingers = pinch + pan, right = pan).
// A pointer that goes down→up with <10px and no second finger is a tap for the tools.
// Only a drag that starts on the pending ghost or a selected brick bypasses the camera (decided in capture phase).
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const down = new Set();
let tap = null, edDrag = null;
function setRay(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
function pick(e, skip) {
  setRay(e);
  return ray.intersectObjects([base.top, ...world.children.filter(m => m !== skip)], false)[0] || null;
}
function endDrag(apply) {
  const d = edDrag;
  edDrag = null;
  if (d.kind === 'brick') {
    d.mesh.visible = true;
    ghost.visible = false;
    if (apply && d.cand && d.ok) commit(() => { build.bricks[d.idx] = d.cand; });
    else refreshGhost();
  }
  controls.enabled = true;
}
function handOverToCamera(e) {
  // OrbitControls never saw the first finger of a ghost/brick edDrag; replay it so the next finger becomes a pinch
  controls.enabled = true;
  renderer.domElement.dispatchEvent(new PointerEvent('pointerdown', {
    pointerId: e.pointerId, pointerType: e.pointerType, clientX: e.x, clientY: e.y, isPrimary: true, bubbles: true, button: 0, buttons: 1,
  }));
}
view.addEventListener('pointerdown', e => {
  if (!e.isTrusted) return;
  down.add(e.pointerId);
  if (mode !== 'editor') return;
  if (down.size > 1) {
    if (tap) tap.multi = true;
    if (edDrag) { const first = edDrag.start; endDrag(false); handOverToCamera(first); }
    return;
  }
  if (e.button !== 0) return;
  tap = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, multi: false };
  const start = { pointerId: e.pointerId, pointerType: e.pointerType, x: e.clientX, y: e.clientY };
  setRay(e);
  if (pending && ghost.visible && ray.intersectObject(ghost, false).length) {
    edDrag = { kind: 'ghost', start };
  } else if (tool === 'select' && selected.size === 1) {
    const mesh = pick(e)?.object;
    if (mesh?.userData.idx !== undefined && selected.has(mesh.userData.idx)) edDrag = { kind: 'brick', start, mesh, idx: mesh.userData.idx };
  }
  if (edDrag) controls.enabled = false;
}, true);
view.addEventListener('pointermove', e => {
  if (mode !== 'editor') return;
  if (tap && e.pointerId === tap.id && Math.hypot(e.clientX - tap.x0, e.clientY - tap.y0) > 10) tap.moved = true;
  if (!edDrag || e.pointerId !== edDrag.start.pointerId || !tap?.moved) return;
  edDrag.start.x = e.clientX; edDrag.start.y = e.clientY;
  if (edDrag.kind === 'ghost') { const hit = pick(e); if (hit) pendingAt(hit); return; }
  edDrag.mesh.visible = false;
  const hit = pick(e, edDrag.mesh), b = build.bricks[edDrag.idx];
  if (!hit) { ghost.visible = false; edDrag.cand = null; return; }
  edDrag.cand = snapFor(hit, b);
  edDrag.ok = L.validMove(build.bricks, [edDrag.idx], [edDrag.cand], getPart, build.size);
  showGhost(edDrag.cand, getPart(b.partId), edDrag.ok);
});
function handleTap(e) {
  const hit = pick(e);
  if (tool === 'place') { if (hit) pendingAt(hit); return; }
  const i = hit?.object.userData.idx;
  if (i === undefined) selected = new Set();
  else selected.has(i) ? selected.delete(i) : selected.add(i);
  syncWorld();
}
function pointerEnd(e, ok) {
  down.delete(e.pointerId);
  if (mode !== 'editor') { tap = null; return; }
  const isTap = ok && tap && e.pointerId === tap.id && !tap.moved && !tap.multi;
  if (tap && e.pointerId === tap.id) tap = null;
  const onGhost = edDrag?.kind === 'ghost';
  if (edDrag && e.pointerId === edDrag.start.pointerId) endDrag(ok);
  if (isTap && !onGhost) handleTap(e);
}
addEventListener('pointerup', e => pointerEnd(e, true));
addEventListener('pointercancel', e => pointerEnd(e, false));

// ---------- register custom part ----------
const reg = { part: null, img: null, color: '#A0A5A9', kind: 'brick', w: 2, d: 4, h: 3, nameTouched: false };
const regCanvas = $('#regCanvas');
function openRegister(p) {
  Object.assign(reg, p
    ? { part: p, img: null, color: p.color || '#A0A5A9', kind: p.kind, w: p.w, d: p.d, h: p.h, nameTouched: true }
    : { part: null, img: null, color: '#A0A5A9', kind: 'brick', w: 2, d: 4, h: 3, nameTouched: false });
  $('#regTitle').textContent = p ? '내 부품 편집' : '사진으로 부품 등록';
  $('#regName').value = p ? p.name : '';
  show($('#regDelete'), !!p);
  regCanvas.width = regCanvas.height = 10;
  if (p?.photo) loadRegImage(p.photo);
  go('register');
  renderReg();
}
function loadRegImage(src) {
  const img = new Image();
  img.onload = () => {
    reg.img = img;
    const s = Math.min(1, 900 / Math.max(img.width, img.height));
    regCanvas.width = Math.round(img.width * s);
    regCanvas.height = Math.round(img.height * s);
    regCanvas.getContext('2d').drawImage(img, 0, 0, regCanvas.width, regCanvas.height);
  };
  img.src = src;
}
$('#regFile').onchange = e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const url = URL.createObjectURL(f);
  loadRegImage(url);
};
regCanvas.addEventListener('pointerdown', e => {
  if (!reg.img) return;
  const ctx = regCanvas.getContext('2d'), r = regCanvas.getBoundingClientRect();
  const x = Math.round((e.clientX - r.left) * regCanvas.width / r.width), y = Math.round((e.clientY - r.top) * regCanvas.height / r.height);
  ctx.drawImage(reg.img, 0, 0, regCanvas.width, regCanvas.height);
  const px = ctx.getImageData(Math.max(0, x - 5), Math.max(0, y - 5), 11, 11).data;
  let rr = 0, gg = 0, bb = 0;
  const n = px.length / 4;
  for (let i = 0; i < px.length; i += 4) { rr += px[i]; gg += px[i + 1]; bb += px[i + 2]; }
  reg.color = '#' + [rr, gg, bb].map(v => Math.round(v / n).toString(16).padStart(2, '0')).join('');
  ctx.lineWidth = 4; ctx.strokeStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.stroke();
  renderReg();
});
function renderReg() {
  $('#regSwatch').style.background = reg.color;
  const cname = allColors().find(c => c.hex.toLowerCase() === reg.color.toLowerCase())?.name || L.nearestColorName(reg.color);
  $('#regColorName').textContent = cname;
  $('#regKind').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.kind === reg.kind));
  if (reg.kind === 'slope') reg.d = Math.max(2, reg.d);
  for (const s of document.querySelectorAll('.stepper')) s.querySelector('b').textContent = reg[s.dataset.k];
  show($('.stepper[data-k="h"]'), reg.kind === 'box');
  if (!reg.nameTouched) $('#regName').value = L.defaultName(cname, reg.kind, reg.w, reg.d);
}
$('#regKind').onclick = e => { if (e.target.dataset.kind) { reg.kind = e.target.dataset.kind; renderReg(); } };
for (const s of document.querySelectorAll('.stepper')) {
  const [minus, plus] = s.querySelectorAll('button'), k = s.dataset.k;
  const min = () => (k === 'd' && reg.kind === 'slope' ? 2 : 1);
  minus.onclick = () => { reg[k] = Math.max(min(), reg[k] - 1); renderReg(); };
  plus.onclick = () => { reg[k] = Math.min(16, reg[k] + 1); renderReg(); };
}
$('#regName').oninput = () => { reg.nameTouched = true; };
$('#regBack').onclick = () => (build ? openEditor(build) : go('home'));
$('#regSave').onclick = () => {
  let photo = reg.part?.photo;
  if (reg.img) {
    const c = document.createElement('canvas'), s = 160 / Math.max(reg.img.width, reg.img.height);
    c.width = Math.round(reg.img.width * s); c.height = Math.round(reg.img.height * s);
    c.getContext('2d').drawImage(reg.img, 0, 0, c.width, c.height);
    photo = c.toDataURL('image/jpeg', 0.75);
  }
  const p = {
    id: reg.part?.id || 'c-' + uid(), kind: reg.kind, w: reg.w, d: reg.d,
    h: reg.kind === 'box' ? reg.h : L.heightOf({ kind: reg.kind }),
    name: $('#regName').value.trim() || L.defaultName(L.nearestColorName(reg.color), reg.kind, reg.w, reg.d),
    photo, color: reg.color,
  };
  if (reg.part) Object.assign(reg.part, p); else data.parts.push(p);
  if (!allColors().some(c => c.hex.toLowerCase() === reg.color.toLowerCase())) data.colors.push({ hex: reg.color, name: L.nearestColorName(reg.color) });
  persist();
  curPartId = p.id; curColor = p.color; tab = 'mine';
  build ? openEditor(build) : go('home');
};
$('#regDelete').onclick = () => {
  const p = reg.part;
  const used = data.builds.filter(b => b.bricks.some(x => x.partId === p.id));
  const msg = used.length
    ? `"${p.name}"은(는) 작품 ${used.length}개에서 쓰고 있어요. 삭제하면 그 작품에서 이 부품 블록도 사라져요. 삭제할까요?`
    : `"${p.name}"을(를) 삭제할까요?`;
  if (!confirm(msg)) return;
  data.parts = data.parts.filter(x => x !== p);
  for (const b of used) b.bricks = L.compactSteps(b.bricks.filter(x => x.partId !== p.id));
  persist();
  if (curPartId === p.id) curPartId = 'brick-2x4';
  build ? openEditor(build) : go('home');
};

// ---------- player ----------
const haloMat = new THREE.MeshBasicMaterial({ color: '#ffd23f', side: THREE.BackSide, transparent: true, depthWrite: false });
let P = null;
function openPlayer() {
  const bricks = L.compactSteps(build.bricks).filter(b => getPart(b.partId));
  if (!bricks.length) return alert('아직 블록이 없어요. 먼저 블록을 놓아 주세요.');
  go('player');
  controls.enabled = true; // same orbit/pinch/pan camera as the editor
  base.group.visible = false;
  world.clear();
  const pivot = new THREE.Group();
  world.add(pivot);
  const items = bricks.map(b => {
    const part = getPart(b.partId), mesh = makeMesh(b, part);
    pivot.add(mesh);
    return { b, mesh, y0: mesh.position.y, part };
  });
  const box = new THREE.Box3().setFromObject(pivot), c = box.getCenter(new THREE.Vector3());
  pivot.position.set(-c.x, -c.y, -c.z);
  for (const it of items) {
    const h = L.heightOf(it.part) * PH, halo = new THREE.Mesh(partGeometry(it.part).geo, haloMat);
    halo.scale.setScalar(1.08);
    halo.position.set(-0.04 * it.part.w, -0.04 * h, -0.04 * it.part.d);
    halo.visible = false;
    it.mesh.add(halo);
    it.halo = halo;
  }
  const N = L.stepCount(bricks);
  const byStep = Array.from({ length: N }, (_, s) => items.filter(it => it.b.step === s));
  byStep.forEach(list => list.forEach((it, i) => { it.i = i; it.m = list.length; }));
  const secs = L.sections(bricks);
  // at: last step the playback came to rest on; seen: sections whose "준비" card was already dismissed
  P = { items, byStep, N, secs, p: 0, target: null, radius: box.getBoundingSphere(new THREE.Sphere()).radius, shownStep: -1, landed: -1, landedAt: 0,
    at: 0, seen: new Set(), card: null };
  world.rotation.y = 0;
  frameCamera();
  const marks = $('#plBar .marks');
  marks.innerHTML = '';
  if (secs.length > 1) secs.forEach((sc, i) => {
    const el = document.createElement('div');
    el.className = 'sec';
    el.style.bottom = (sc.start / N * 100) + '%';
    el.style.height = ((sc.end - sc.start + 1) / N * 100) + '%';
    el.innerHTML = `<b>${i + 1}</b>`;
    marks.append(el);
  });
  show($('#plStart'), false);
  goStep(1);
  updatePlayer(0);
}
function partChip(g) {
  const part = getPart(g.partId), el = document.createElement('span');
  el.className = 'pc';
  el.innerHTML = `<img alt=""><span></span><span class="n"></span>`;
  el.querySelector('img').src = partIcon(part, part.kind === 'box' ? part.color : g.color);
  el.querySelector('span').textContent = part.kind === 'box' ? part.name : sizeLabel(part);
  el.querySelector('.n').textContent = '×' + g.count;
  return el;
}
function frameCamera() {
  const v = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(v / 2) * camera.aspect);
  const dist = Math.max(P.radius, 1.5) / Math.sin(Math.min(v, hf) / 2) * 1.25;
  controls.target.set(0, 0, 0); // the model is re-centred at the origin by the pivot
  camera.position.set(0, Math.sin(0.55), Math.cos(0.55)).multiplyScalar(dist);
  controls.update();
}
$('#plFit').onclick = () => frameCamera();
const easeOut = t => 1 - Math.pow(1 - t, 3);
const STEP_SECONDS = 1.4; // one step's bricks take this long to drop and land
const secOf = k => P.secs.findIndex(sc => k - 1 >= sc.start && k - 1 <= sc.end);
function updatePlayer(dt) {
  if (P.target !== null) {
    if (Math.abs(P.target - P.p) > 1) P.p = P.target - Math.sign(P.target - P.p); // long jumps: only the last step animates
    const d = P.target - P.p;
    P.p += Math.sign(d) * Math.min(Math.abs(d), dt / STEP_SECONDS);
    if (P.p === P.target) {
      P.target = null;
      P.at = P.p;
      for (const si of P.seen) if (P.secs[si].start + 1 > P.at) P.seen.delete(si); // went back before it: show it again next time
    }
  }
  $('#plBar .fill').style.height = $('#plBar .thumb').style.bottom = (P.p / P.N * 100) + '%';
  const p = P.p, cur = Math.ceil(p - 1e-4), f = p - (cur - 1), rounded = Math.round(p), now = performance.now();
  const settled = Math.abs(p - rounded) < 0.003;
  if (settled && P.landed !== rounded) { P.landed = rounded; P.landedAt = now; }
  if (!settled) P.landed = -1;
  const age = (now - P.landedAt) / 1000;
  haloMat.opacity = Math.max(0, 0.9 * (1 - age / 1.4));
  for (const it of P.items) {
    const s = it.b.step + 1;
    let y = 0, vis = s < cur;
    if (s === cur) {
      const st = Math.min(0.12, 0.6 / it.m), t = Math.min(1, Math.max(0, (f - it.i * st) / (1 - (it.m - 1) * st)));
      vis = t > 0;
      y = (1 - easeOut(t)) * DROP;
    }
    it.mesh.visible = vis;
    it.mesh.position.y = it.y0 + y;
    it.halo.visible = settled && s === rounded && haloMat.opacity > 0;
  }
  const k = Math.max(1, rounded);
  if (k !== P.shownStep) {
    P.shownStep = k;
    $('#plCounter').textContent = (P.secs.length > 1 ? `${secOf(k) + 1}구간 · ` : '') + `${k} / ${P.N}`;
    const need = $('#plNeed');
    need.innerHTML = '<span class="label">이번에 필요한 부품</span>';
    for (const g of L.groupParts(P.byStep[k - 1].map(it => it.b))) need.append(partChip(g));
  }
  $('#plPrev').disabled = k <= 1;
  $('#plNext').disabled = k >= P.N;
}
// Moving forward into a section shows its "준비" card first; the step animates after 준비됐어요.
function goStep(k) {
  k = Math.min(P.N, Math.max(1, k));
  const si = secOf(k);
  if (si >= 0 && P.secs[si].start + 1 > P.at && !P.seen.has(si)) return showSecCard(si, k);
  P.target = k;
}
function showSecCard(si, k) {
  const sc = P.secs[si];
  P.card = { si, k };
  P.target = null;
  $('#plCardTitle').textContent = P.secs.length > 1 ? `${si + 1}구간: 이 부품을 준비하세요` : '이 부품을 준비하세요';
  $('#plAll').innerHTML = '';
  for (const g of L.groupParts(P.items.filter(it => it.b.step >= sc.start && it.b.step <= sc.end).map(it => it.b))) $('#plAll').append(partChip(g));
  show($('#plStart'), true);
}
function closeCard(ready) {
  const c = P.card;
  P.card = null;
  show($('#plStart'), false);
  if (ready) { P.seen.add(c.si); P.target = c.k; }
}
$('#plGo').onclick = () => closeCard(true);
$('#plPrev').onclick = () => (P.card ? closeCard(false) : goStep(Math.round(P.target ?? P.p) - 1));
$('#plNext').onclick = () => (P.card ? closeCard(true) : goStep(Math.round(P.target ?? P.p) + 1));
$('#plEdit').onclick = () => openEditor(build);
$('#plHome').onclick = () => go('home');
// 단계 막대: bottom = step 1, the fill grows as the model is built. Drag scrubs, tap jumps.
const plBar = $('#plBar');
let barDrag = null;
const barPos = e => { const r = plBar.querySelector('.track').getBoundingClientRect(); return Math.min(1, Math.max(0, (r.bottom - e.clientY) / r.height)) * P.N; };
plBar.addEventListener('pointerdown', e => {
  if (!P || P.card) return;
  plBar.setPointerCapture(e.pointerId);
  barDrag = { id: e.pointerId, y0: e.clientY, moved: false };
});
plBar.addEventListener('pointermove', e => {
  if (!barDrag || e.pointerId !== barDrag.id) return;
  if (Math.abs(e.clientY - barDrag.y0) > 8) barDrag.moved = true;
  if (barDrag.moved) { P.target = null; P.p = Math.min(P.N, Math.max(1, barPos(e))); }
});
function barEnd(e) {
  if (!barDrag || e.pointerId !== barDrag.id) return;
  const moved = barDrag.moved;
  barDrag = null;
  goStep(moved ? Math.round(P.p) : Math.ceil(barPos(e)));
}
plBar.addEventListener('pointerup', barEnd);
plBar.addEventListener('pointercancel', barEnd);

// ---------- loop ----------
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  // editor: put the view centre in the middle of the free area between the side panels
  const st = mode === 'editor' && $('#editor .stage').getBoundingClientRect();
  if (st && st.width) camera.setViewOffset(innerWidth, innerHeight,
    innerWidth / 2 - (st.left + st.width / 2), innerHeight / 2 - (st.top + st.height / 2), innerWidth, innerHeight);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  if (mode === 'player' && P) frameCamera();
}
addEventListener('resize', resize);
resize();
// ✓/✕ float to the right of the pending ghost (left if no room), kept inside the free stage area
const gBox = new THREE.Box3(), gV = new THREE.Vector3();
function placeGhostBtns() {
  const el = $('#ghostBtns'), on = mode === 'editor' && !!pending && ghost.visible;
  show(el, on);
  if (!on) return;
  camera.updateMatrixWorld();
  gBox.setFromObject(ghost);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    gV.set(i & 1 ? gBox.max.x : gBox.min.x, i & 2 ? gBox.max.y : gBox.min.y, i & 4 ? gBox.max.z : gBox.min.z).project(camera);
    const sx = (gV.x + 1) / 2 * innerWidth, sy = (1 - gV.y) / 2 * innerHeight;
    x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
  }
  const st = $('#editor .stage').getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight, gap = 14;
  const act = $('#actBar'), bottom = act.classList.contains('hidden') ? st.bottom : Math.min(st.bottom, act.getBoundingClientRect().top);
  let x = x1 + gap;
  if (x + w > st.right - 8 && x0 - gap - w >= st.left + 8) x = x0 - gap - w;
  x = Math.min(Math.max(x, st.left + 8), st.right - 8 - w);
  const y = Math.min(Math.max((y0 + y1) / 2 - h / 2, st.top + 8), bottom - 8 - h);
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
let lastT = performance.now();
renderer.setAnimationLoop(t => {
  const dt = Math.min(0.1, (t - lastT) / 1000);
  lastT = t;
  if (mode === 'editor' || mode === 'player') controls.update();
  if (mode === 'player' && P) updatePlayer(dt);
  placeGhostBtns();
  if (mode === 'editor' || mode === 'player') renderer.render(scene, camera);
});
go('home');
