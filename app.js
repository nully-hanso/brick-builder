import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as L from './logic.js?v=13'; // bump ?v= in index.html and here on each release so iPads don't mix old and new files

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

// 설명서 사진 images: IndexedDB 'brickBuilder' / store 'photos', key = id, value = JPEG Blob (localStorage is too small).
// build.photoSteps = [{id}] (in localStorage with the build) lists them in step order.
let idbOpen = null;
const idb = () => (idbOpen ||= new Promise((ok, no) => {
  const r = indexedDB.open('brickBuilder', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('photos');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
}).catch(e => { idbOpen = null; throw e; }));
async function photoTx(write, fn) {
  const db = await idb();
  return new Promise((ok, no) => {
    const t = db.transaction('photos', write ? 'readwrite' : 'readonly'), r = fn(t.objectStore('photos'));
    t.oncomplete = () => ok(r?.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
const photoPut = list => photoTx(true, st => list.forEach(([id, blob]) => st.put(blob, id)));
const photoGet = id => photoTx(false, st => st.get(id));
const photoUrls = new Map(); // id → object URL
async function photoUrl(id) {
  if (!photoUrls.has(id)) {
    const blob = await photoGet(id).catch(() => null);
    if (!blob) return null;
    photoUrls.set(id, URL.createObjectURL(blob));
  }
  return photoUrls.get(id);
}
function dropPhotos(ids = []) {
  ids.forEach(id => { URL.revokeObjectURL(photoUrls.get(id)); photoUrls.delete(id); });
  if (ids.length) photoTx(true, st => ids.forEach(id => st.delete(id))).catch(() => warn('사진 파일을 다 지우지 못했어요. (작품은 그대로예요)'));
}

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
    } else if (L.isRound(kind)) body = new THREE.CylinderGeometry(w / 2, w / 2, h, 32).translate(w / 2, h / 2, d / 2);
    else body = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2);
    const list = [body.index ? body.toNonIndexed() : body];
    if (kind !== 'tile' && kind !== 'rtile') {
      for (let x = 0; x < w; x++) for (let z = 0; z < (kind === 'slope' ? 1 : d); z++) {
        let sx = x + 0.5, sz = z + 0.5;
        if (L.isRound(kind)) { // skip studs outside the round edge; pull the 2×2 ones in a hair so they don't poke through the wall of the part above
          const c = w / 2, r = Math.hypot(sx - c, sz - c), k = r ? Math.min(1, (c - STUD_R - 0.02) / r) : 1;
          if (r + STUD_R > c + 0.01) continue;
          sx = c + (sx - c) * k; sz = c + (sz - c) * k;
        }
        list.push(studGeo.clone().translate(sx, h + STUD_H / 2, sz).toNonIndexed());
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
function placeObj(o, b, part) { // the turned part's min corner lands on (x, z)
  const r = b.rot || 0;
  o.rotation.y = r * Math.PI / 2;
  o.position.set(b.x + (r === 2 ? part.w : r === 3 ? part.d : 0), b.y * PH, b.z + (r === 1 ? part.w : r === 2 ? part.d : 0));
}
function makeMesh(b, part = getPart(b.partId)) {
  const { geo, edges } = partGeometry(part);
  const m = new THREE.Mesh(geo, partMaterial(part, b.color));
  m.add(new THREE.LineSegments(edges, lineMat));
  placeObj(m, b, part);
  m.userData.brick = b;
  return m;
}

// baseplate: not part of the build steps. n = 0: a faint stud grid floor that fades out around the view centre.
let base = null;
const floorMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, uniforms: { uC: { value: new THREE.Vector3() }, uR: { value: 30 } },
  vertexShader: 'varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: `uniform vec3 uC; uniform float uR; varying vec3 vW;
    void main() {
      vec2 g = abs(fract(vW.xz - 0.5) - 0.5) / fwidth(vW.xz);
      float line = 1.0 - min(min(g.x, g.y), 1.0), fade = 1.0 - smoothstep(uR * 0.25, uR, distance(vW.xz, uC.xz));
      gl_FragColor = vec4(0.42, 0.5, 0.6, 0.06 * fade + 0.4 * line * fade);
    }`,
});
function makeBaseplate(n) {
  if (base?.n === n) return base;
  if (base) scene.remove(base.group);
  if (!n) {
    const group = new THREE.Group(), top = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000).rotateX(-Math.PI / 2), floorMat);
    top.userData.base = true;
    group.add(top);
    scene.add(group);
    return (base = { n, group, top });
  }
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
  if (m === 'home' && !unlocked) m = 'kids'; // the grown-up screens need the PIN first
  mode = m;
  for (const s of ['kids', 'home', 'editor', 'register', 'player', 'photoImp']) show($('#' + s), s === m);
  if (m === 'kids') renderKids();
  ghost.visible = false;
  openDrawer(null);
  $('#player').classList.remove('hint-on');
  if (m === 'home') renderHome();
  resize();
}

// ---------- child home (설명서 고르기) and the grown-up lock ----------
let unlocked = false; // lasts until "설명서 화면으로" or a reload
function renderKids() {
  const list = $('#kidsList'), builds = data.builds.filter(b => b.bricks.length).sort((a, c) => c.updated - a.updated);
  list.innerHTML = builds.length ? '' : '<p class="hint" style="font-size:22px">아직 설명서가 없어요</p><p class="hint">어른이 "편집 모드"에서 만들어 줄 수 있어요</p>';
  for (const b of builds) {
    const el = document.createElement('button');
    el.className = 'kcard';
    el.innerHTML = '<img alt=""><b></b><small></small>';
    if (b.thumb) el.querySelector('img').src = b.thumb;
    el.querySelector('b').textContent = b.name;
    el.querySelector('small').textContent = `${L.stepCount(b.bricks)}단계`;
    el.onclick = () => { openEditor(b); openPlayer(true); };
    list.append(el);
  }
}
// shortcut: the PIN is stored in plain text: it is a child lock, not security
const PIN_KEY = 'brickBuilder.pin';
const pin = { step: 'enter', buf: '', first: '', answer: 0, then: null };
function openPin(step, then) {
  Object.assign(pin, { step, buf: '', first: '', then });
  show($('#pinForgotBox'), false);
  show($('#pinKeys'), true);
  show($('#pinDots'), true);
  show($('#pinForgot'), step === 'enter');
  renderPin();
  show($('#pin'), true);
}
function renderPin(msg) {
  $('#pinMsg').textContent = msg || { enter: '편집 모드 비밀번호를 눌러 주세요', set1: '편집 모드 비밀번호 4자리를 정해 주세요', set2: '한 번 더 눌러 주세요' }[pin.step];
  $('#pinDots').querySelectorAll('i').forEach((d, k) => d.classList.toggle('on', k < pin.buf.length));
}
function shakePin(msg) {
  pin.buf = '';
  const c = $('.pincard');
  c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake');
  renderPin(msg);
}
function pinDone() {
  const v = pin.buf;
  if (pin.step === 'enter') {
    if (v !== localStorage.getItem(PIN_KEY)) return shakePin('틀렸어요. 다시 눌러 주세요');
  } else if (pin.step === 'set1') {
    Object.assign(pin, { step: 'set2', first: v, buf: '' });
    return renderPin();
  } else if (v !== pin.first) {
    pin.step = 'set1';
    return shakePin('서로 달라요. 처음부터 다시 정해 주세요');
  } else {
    try { localStorage.setItem(PIN_KEY, v); } catch { return shakePin('저장하지 못했어요'); }
  }
  show($('#pin'), false);
  pin.then?.();
}
$('#pinKeys').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.k === 'cancel') return show($('#pin'), false);
  if (b.dataset.k === 'back') pin.buf = pin.buf.slice(0, -1);
  else if (pin.buf.length < 4) pin.buf += b.textContent;
  renderPin();
  if (pin.buf.length === 4) setTimeout(pinDone, 150); // let the 4th dot show first
};
function askGrownUp(msg) {
  const a = 12 + Math.floor(Math.random() * 8), b = 3 + Math.floor(Math.random() * 7);
  pin.answer = a * b;
  $('#pinQ').textContent = `${a} × ${b} = ?`;
  $('#pinA').value = '';
  show($('#pinKeys'), false);
  show($('#pinDots'), false);
  show($('#pinForgot'), false);
  show($('#pinForgotBox'), true);
  renderPin(msg || '어른 확인: 문제를 풀면 새 비밀번호를 정할 수 있어요');
}
$('#pinForgot').onclick = () => askGrownUp();
$('#pinACancel').onclick = () => show($('#pin'), false);
$('#pinAOk').onclick = () => {
  if (+$('#pinA').value === pin.answer) return openPin('set1', pin.then);
  askGrownUp();
  shakePin('답이 달라요. 새 문제를 풀어 주세요');
};
$('#editModeBtn').onclick = () => openPin(localStorage.getItem(PIN_KEY) ? 'enter' : 'set1', () => { unlocked = true; go('home'); });
$('#pinChange').onclick = () => openPin('set1', () => alert('비밀번호를 바꿨어요'));
$('#toKids').onclick = () => { unlocked = false; go('kids'); };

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
      if (a === 'play') { openEditor(b); openPlayer(false); }
      if (a === 'rename') {
        const n = prompt('새 이름', b.name);
        if (n?.trim()) { b.name = n.trim(); persist(); renderHome(); }
      }
      if (a === 'del' && confirm(`"${b.name}"을(를) 삭제할까요? 되돌릴 수 없어요.`)) {
        data.builds = data.builds.filter(x => x !== b); persist(); renderHome();
        dropPhotos(b.photoSteps?.map(x => x.id));
      }
    };
    list.append(el);
  }
}
let newSize = 0;
$('#newBtn').onclick = () => show($('#newSize'), true);
$('#newSize').onclick = e => {
  const s = e.target.dataset.size;
  if (s) { newSize = +s; $('#newSize').querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', x === e.target)); }
};
$('#newGo').onclick = $('#newPhoto').onclick = e => {
  const b = { id: uid(), name: `작품 ${data.builds.length + 1}`, size: newSize, bricks: [], oneStep: true, stepClosed: false, updated: Date.now() };
  data.builds.push(b);
  persist();
  show($('#newSize'), false);
  openEditor(b);
  if (e.currentTarget.id === 'newPhoto') openPhotoImport();
};

$('#exportBtn').onclick = () => {
  // 설명서 사진 are a temporary building aid kept only on this device: backups leave them out
  const builds = data.builds.map(({ photoSteps, photoAt, photoBase, ...b }) => b);
  const blob = new Blob([JSON.stringify({ app: 'brick-builder', version: 1, exported: new Date().toISOString(), ...data, builds })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `블록조립-백업-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
const num = v => Number.isFinite(v);
const validBrick = b => b && typeof b.partId === 'string' && typeof b.color === 'string' && [b.x, b.y, b.z, b.step].every(num) && [0, 1, 2, 3].includes(b.rot);
$('#importFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let inc;
  try { inc = JSON.parse(await f.text()); } catch { return alert('백업 파일을 읽을 수 없어요.'); }
  const builds = (Array.isArray(inc.builds) ? inc.builds : []).filter(b => b && typeof b.name === 'string' && Array.isArray(b.bricks) && [0, 16, 32].includes(b.size));
  const parts = (Array.isArray(inc.parts) ? inc.parts : []).filter(p => p && typeof p.id === 'string' && L.KIND_KO[p.kind] && [p.w, p.d, p.h].every(num));
  if (!builds.length && !parts.length) return alert('불러올 작품이나 부품이 없어요.');
  if (!confirm(`작품 ${builds.length}개, 내 부품 ${parts.length}개를 지금 데이터에 합칠까요?`)) return;
  for (const p of parts) if (!getPart(p.id)) data.parts.push(p);
  for (const c of Array.isArray(inc.colors) ? inc.colors : []) {
    if (/^#[0-9a-f]{6}$/i.test(c?.hex) && !allColors().some(x => x.hex === c.hex)) data.colors.push({ hex: c.hex, name: String(c.name || '내 색') });
  }
  const objs = v => (Array.isArray(v) ? v.filter(x => x && typeof x.id === 'string') : []);
  const usedPhotos = new Set(data.builds.flatMap(x => (x.photoSteps || []).map(p => p.id)));
  for (const b of builds) {
    const dup = data.builds.some(x => x.id === b.id);
    const refs = L.pruneRefs(b.bricks.filter(validBrick), objs(b.groups), objs(b.links));
    const photoSteps = []; // only photos still on this device and not used by another build
    for (const p of objs(b.photoSteps)) if (!usedPhotos.has(p.id) && await photoGet(p.id).catch(() => null)) { usedPhotos.add(p.id); photoSteps.push({ id: p.id }); }
    const { photoSteps: _, photoAt, photoBase, ...rest } = b;
    data.builds.push({ ...rest, id: dup ? uid() : b.id || uid(), name: dup ? b.name + ' (불러옴)' : b.name, ...refs,
      ...(photoSteps.length ? { photoSteps, photoBase: num(photoBase) ? photoBase : 0 } : { bricks: L.compactSteps(refs.bricks) }), updated: b.updated || Date.now() });
  }
  persist();
  renderHome();
};

// ---------- editor ----------
let build = null, tool = 'place', curPartId = 'brick-2x4', curColor = '#C91A09', tab = 'brick';
let undoStack = [], redoStack = [];
let pending = null, pendingOk = false, lastHit = null; // place tool: ghost waiting for 놓기 ✓
let selected = new Set(); // select tool: indices into build.bricks
let viewStep = null; // 단계 보기: show steps 1..viewStep only (null = everything)
let floating = new Set(), lastTap = null; // lastTap: {i, t, k} for drilling into groups

function openEditor(b) {
  if (build !== b) { undoStack = []; redoStack = []; }
  build = b;
  b.groups ||= []; b.links ||= [];
  pending = null; selected = new Set();
  if (photoMode()) b.photoAt = Math.min(b.photoAt || 0, b.photoSteps.length - 1);
  viewStep = photoMode() ? photoStep() + 1 : null; // photo mode previews up to the shown photo's step
  makeBaseplate(b.size).group.visible = true;
  controls.enabled = true;
  $('#edName').textContent = b.name;
  $('#oneStep').checked = b.oneStep;
  go('editor');
  syncWorld();
  fitView(true);
  updateStepUI();
  renderPalette();
  renderPhotoPane(); // also calls resize()
}
const selHaloMat = new THREE.MeshBasicMaterial({ color: '#00b7ff', side: THREE.BackSide, transparent: true, depthWrite: false });
const stepHaloMat = new THREE.MeshBasicMaterial({ color: '#ffd23f', side: THREE.BackSide, transparent: true, depthWrite: false });
const floatHaloMat = new THREE.MeshBasicMaterial({ color: '#ff2a2a', side: THREE.BackSide, transparent: true, depthWrite: false });
function addHalo(m, part, mat, t) {
  // backface shell a fixed t thicker on every side: an outline that reads on any brick color
  const h = L.heightOf(part) * PH, halo = new THREE.Mesh(partGeometry(part).geo, mat);
  halo.scale.set((part.w + 2 * t) / part.w, (h + 2 * t) / h, (part.d + 2 * t) / part.d);
  halo.position.set(-t, -t, -t);
  m.add(halo);
}
function hiddenTest() { // hidden groups hide their bricks in the editor only (never in the player)
  const hid = new Set(build.groups.filter(g => g.hidden).map(g => g.id));
  return b => hid.size > 0 && L.groupPath(build.groups, b.g).some(id => hid.has(id));
}
function syncWorld() {
  world.clear();
  world.rotation.y = 0;
  world.position.set(0, 0, 0);
  floating = new Set(L.floatingBricks(build.bricks, getPart, build.size));
  const hidden = hiddenTest();
  build.bricks.forEach((b, i) => {
    const part = getPart(b.partId);
    if (!part || hidden(b) || (viewStep !== null && b.step >= viewStep)) return;
    const m = makeMesh(b, part);
    m.userData.idx = i;
    if (selected.has(i)) addHalo(m, part, selHaloMat, 0.08);
    if (floating.has(i)) addHalo(m, part, floatHaloMat, selected.has(i) ? 0.045 : 0.08);
    else if (viewStep !== null && b.step === viewStep - 1 && !selected.has(i)) addHalo(m, part, stepHaloMat, 0.08);
    world.add(m);
  });
  if (!build.size) base.group.position.y = L.groundLevel(build.bricks, 0) * PH;
  $('#floatPill').textContent = `⚠ 공중에 뜬 블록 ${floating.size}개`;
  show($('#floatPill'), mode === 'editor' && floating.size > 0);
  refreshGhost();
  updateActBar();
}
// the fov that frames the model: on phones only the visible .stage (between the bars) counts, elsewhere the whole screen
function fitFov() {
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), st = isPhone && $(`#${mode} .stage`)?.getBoundingClientRect();
  const fh = st?.height ? st.height / innerHeight : 1, fw = st?.width ? st.width / innerWidth : 1;
  return Math.min(2 * Math.atan(t * fh), 2 * Math.atan(t * camera.aspect * fw));
}
function fitView(resetAngle) {
  const box = new THREE.Box3();
  for (const m of world.children) box.expandByObject(m);
  const n = build.size || 12, o = build.size ? 0 : -6;
  if (box.isEmpty()) box.set(new THREE.Vector3(o, 0, o), new THREE.Vector3(o + n, 0.5, o + n));
  const c = box.getCenter(new THREE.Vector3()), r = Math.max(2, box.getBoundingSphere(new THREE.Sphere()).radius);
  const dir = camera.position.clone().sub(controls.target);
  if (resetAngle || dir.lengthSq() < 1e-6 || dir.y <= 0) dir.set(0, 0.75, 1.35);
  controls.target.copy(c);
  camera.position.copy(c).add(dir.normalize().multiplyScalar(r / Math.sin(fitFov() / 2) * 1.15));
}
$('#fitBtn').onclick = () => fitView();

const snapshot = () => JSON.stringify({ bricks: build.bricks, groups: build.groups, links: build.links, oneStep: build.oneStep, stepClosed: build.stepClosed, photoBase: build.photoBase || 0 });
function commit(fn) {
  undoStack.push(snapshot());
  if (undoStack.length > 300) undoStack.shift();
  redoStack = [];
  fn();
  afterChange();
}
function afterChange() {
  Object.assign(build, L.pruneRefs(build.bricks, build.groups, build.links)); // drops emptied groups/links
  // Photo mode: brick step photoBase + k-1 belongs to photo k, so steps are NOT compacted (an empty photo step must keep its number);
  // they are compacted once the photos are gone (finishPhotos / last photo deleted).
  if (photoMode()) viewStep = photoStep() + 1;
  else {
    build.bricks = L.compactSteps(build.bricks); // keeps order and length, so selected indices stay valid
    if (viewStep !== null && viewStep >= L.stepCount(build.bricks)) viewStep = null;
  }
  build.updated = Date.now();
  persist();
  syncWorld();
  updateStepUI();
  if (tab === 'group' || tab === 'link') renderPalette();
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
  const pm = photoMode();
  show($('#nextStep'), !build.oneStep && !pm);
  show($('#oneStep').parentElement, !pm); // photo mode: every brick goes into the shown photo's step
  $('#nextStep').disabled = open || !total;
  $('#secInfo').textContent = `구간 ${Math.max(1, L.sections(build.bricks).length)}개`;
  $('#autoSec').disabled = !total;
  $('#reorderBtn').disabled = total < 2;
  const sv = $('#stepView');
  sv.max = Math.max(1, total); sv.value = viewStep ?? total; sv.disabled = total < 2;
  $('#stepViewN').textContent = `${viewStep ?? total}/${total}`;
  $('#reorderBtn').classList.toggle('dim', pm);
  if (pm) { // the scrubber walks the photos: photo k previews steps 1..k
    const k = build.photoAt + 1, N = build.photoSteps.length;
    $('#stepInfo').textContent = `${k}단계 · 블록 ${build.bricks.filter(b => b.step === photoStep()).length}개`;
    sv.max = N; sv.value = k; sv.disabled = N < 2;
    $('#stepViewN').textContent = `${k}/${N}`;
  }
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}
$('#oneStep').onchange = e => commit(() => { build.oneStep = e.target.checked; build.stepClosed = true; });
$('#nextStep').onclick = () => commit(() => { build.stepClosed = true; });
$('#autoSec').onclick = () => commit(() => { build.bricks = L.autoSections(build.bricks); });
$('#reorderBtn').onclick = () => {
  if (photoMode()) return toast('사진 설명서를 쓰는 동안은 쓸 수 없어요 (사진 순서대로 단계가 정해져요)');
  commit(() => { build.bricks = L.reorderBottomUp(build.bricks, getPart, build.size); }); toast('순서를 다시 정했어요'); };
$('#stepView').oninput = e => {
  const v = +e.target.value;
  if (photoMode()) return setPhoto(v - 1);
  viewStep = v >= L.stepCount(build.bricks) ? null : v;
  syncWorld();
  updateStepUI();
};
function stepAct(fn, failMsg) {
  const r = fn(build.bricks, selIdx());
  if (!r) return toast(failMsg);
  commit(() => { build.bricks = r; });
}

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
$('#tools').onclick = e => { // phone: only the current tool shows, a tap switches to the other one
  const t = e.target.closest('[data-tool]');
  if (t) setTool(isPhone ? (tool === 'select' ? 'place' : 'select') : t.dataset.tool);
};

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
  if (hit.object.userData.base) info = { onBase: true, point: hit.point, ground: L.groundLevel(build.bricks, build.size) };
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
  if (!L.canPlace(build.bricks, pending, getPart, build.size)) { // something is in the way: climb on top of it
    pending = L.shifted(pending, 0, L.nextFit(build.bricks, [], [pending], 1, getPart, build.size) || 0, 0);
  }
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
  const step = photoMode() ? photoStep() : build.oneStep || build.stepClosed || last < 0 ? last + 1 : last;
  pending = null; lastHit = null;
  if (!photoMode()) viewStep = null; // placing always shows the whole build again (photo mode keeps its preview)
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
  const up = dir === 'raise' ? 1 : dir === 'lower' ? -1 : 0;
  if (up && !pending) {
    const fit = L.nextFit(build.bricks, selIdx(), list, up, getPart, build.size);
    return fit ? tryMove(list.map(b => L.shifted(b, 0, fit, 0)), '') : toast(up > 0 ? '위에는 받쳐 줄 블록이 없어요. 다른 블록 위로 끌어 보세요' : '아래에는 놓을 자리가 없어요');
  }
  const dy = up * layerStep(list);
  if (pending) { pending = L.shifted(pending, dx, dy, dz); lastHit = null; refreshGhost(); updateActBar(); return; }
  tryMove(list.map(b => L.shifted(b, dx, dy, dz)), '그쪽으로는 옮길 수 없어요');
}
function rotateAct() {
  if (pending) { pending = L.rotatedInPlace(pending); lastHit = null; refreshGhost(); updateActBar(); return; }
  if (selected.size) tryMove(L.rotatedGroup(selIdx().map(i => build.bricks[i]), getPart), '여기서는 돌릴 수 없어요');
}
function deleteSel() {
  if (!selected.size) return;
  const drop = selected;
  selected = new Set();
  commit(() => { build.bricks = build.bricks.filter((_, i) => !drop.has(i)); });
}
// Several bricks: copies (with their group subtree recreated) go to the first spot that fits, then get selected.
function placeCopies(copies, groups, tries, failMsg) {
  const spot = tries.map(([dx, dy, dz]) => copies.map(c => L.shifted(c, dx, dy, dz)))
    .find(mv => mv.every((m, j) => L.canPlace(build.bricks.concat(mv.filter((_, k) => k !== j)), m, getPart, build.size)));
  if (!spot) return toast(failMsg);
  const last = lastStep(), steps = new Map([...new Set(spot.map(b => b.step))].sort((a, b) => a - b)
    .map((s, k) => [s, photoMode() ? photoStep() : last + 1 + k])); // photo mode: copies join the shown photo's step
  const n = build.bricks.length;
  selected = new Set(spot.map((_, k) => n + k));
  commit(() => {
    build.groups.push(...groups);
    build.bricks.push(...spot.map(({ sec, ...b }) => ({ ...b, step: steps.get(b.step) })));
    build.stepClosed = true;
  });
}
function boxOf(list) {
  const f = list.map(b => ({ b, p: getPart(b.partId) })).map(({ b, p }) => ({ b, h: L.heightOf(p), ...L.footprint(p, b.rot) }));
  const span = (lo, hi) => Math.max(...f.map(hi)) - Math.min(...f.map(lo));
  return { W: span(o => o.b.x, o => o.b.x + o.w), D: span(o => o.b.z, o => o.b.z + o.d), H: span(o => o.b.y, o => o.b.y + o.h) };
}
function mirrorSel(dir) {
  const f = controls.target.clone().sub(camera.position), ax = L.viewAxes(f.x, f.z);
  const [sx, sz] = dir === 'lr' ? ax.right : ax.up.map(v => -v); // 좌우: to the screen's right; 앞뒤: toward the viewer
  const idx = selIdx().sort((a, b) => a - b), { copies, groups } = L.duplicateNodes(build.bricks, build.groups, idx, uid, ' (거울)');
  placeCopies(L.mirrored(copies, getPart, sx ? 'x' : 'z', sx || sz), groups, [[0, 0, 0]], '자리가 없어요');
}
function duplicateSel() {
  if (selected.size > 1) {
    const idx = selIdx().sort((a, b) => a - b), { copies, groups } = L.duplicateNodes(build.bricks, build.groups, idx, uid);
    const { W, D, H } = boxOf(copies);
    return placeCopies(copies, groups, [[W, 0, 0], [-W, 0, 0], [0, 0, D], [0, 0, -D], [0, H, 0]], '복제할 자리가 없어요');
  }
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
  const bar = $('#actBar'), isPending = !!pending, isSel = !isPending && selected.size > 0, on = mode === 'editor' && (isPending || isSel);
  show(bar, on);
  $('#editor').classList.toggle('acting', on); // phone: the action bar takes the dock's place
  if (!on) padOpen = false;
  show($('#dpad'), padOpen);
  bar.querySelector('[data-act="pad"]').classList.toggle('on', padOpen);
  if (drawer === 'more' && !isSel) openDrawer(null);
  bar.classList.toggle('pending', isPending);
  bar.classList.toggle('sel', isSel);
  $('#ghostBtns [data-act="confirm"]').disabled = !pendingOk;
  if (isSel) {
    const sel = selIdx().map(i => build.bricks[i]), l0 = sel[0].link;
    show($('[data-act="group"]'), selected.size > 1);
    $('[data-act="link"]').disabled = !!l0 && sel.every(b => b.link === l0);
    show($('[data-act="unlink"]'), sel.some(b => b.link));
    const base = photoMode() ? build.photoBase || 0 : 0, ss = sel.map(b => b.step), lo = Math.min(...ss) + 1 - base, hi = Math.max(...ss) + 1 - base;
    $('#selStep').textContent = hi < 1 ? '시작 블록' : lo === hi ? `단계 ${lo}` : `단계 ${lo < 1 ? '시작' : lo}–${hi}`;
    show($('[data-act="toBase"]'), photoMode() && hi > 0);
    show($('[data-act="stepSplit"]'), !photoMode() && [...new Set(ss)].some(s => build.bricks.filter(b => b.step === s).length > 1));
    const s = build.bricks[selIdx()[0]].step, secBtn = $('[data-act="sec"]');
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
let padOpen = false; // phone: the ✥ 이동 arrow pad above the action bar
function actClick(e) {
  const a = e.target.closest('[data-act]')?.dataset.act;
  if (a === 'pad') { padOpen = !padOpen; updateActBar(); }
  else if (a === 'color') openDrawer('sheet', 'color');
  else if (a === 'more') openDrawer('more');
  else if (a === 'confirm') confirmPending();
  else if (a === 'sec') toggleSec();
  else if (a === 'cancel' || a === 'deselect') escape();
  else if (a === 'delete') deleteSel();
  else if (a === 'rotate') rotateAct();
  else if (a === 'dup') duplicateSel();
  else if (a === 'mirrorLR' || a === 'mirrorFB') mirrorSel(a === 'mirrorLR' ? 'lr' : 'fb');
  else if (a === 'group') groupSel();
  else if (a === 'stepEarlier' || a === 'stepLater') { // photo mode: whole steps only, so bricks move to the next/previous photo
    const d = a === 'stepEarlier' ? -1 : 1, msg = d < 0 ? '더 앞으로 갈 수 없어요' : '더 뒤로 갈 수 없어요';
    stepAct((bs, ix) => (photoMode() ? L.shiftSteps(bs, ix, d, (build.photoBase || 0) + build.photoSteps.length - 1) : L.moveSteps(bs, ix, d)), msg);
  }
  else if (a === 'toBase') moveToBase(selIdx());
  else if (a === 'stepMerge') stepAct(L.mergePrev, '앞 단계가 없어요');
  else if (a === 'stepSplit') stepAct(L.splitSteps, '');
  else if (a === 'link') linkSel();
  else if (a === 'unlink') unlinkSel();
  else if (a) nudge(a);
}
$('#ghostBtns').onclick = $('#actBar').onclick = $('#dpad').onclick = actClick;
$('#moreSheet').onclick = e => { if (e.target.closest('[data-act]')) { openDrawer(null); actClick(e); } };
addEventListener('keydown', e => {
  if (mode !== 'editor' || e.target.closest?.('input')) return;
  const k = e.key, cmd = e.metaKey || e.ctrlKey;
  if (cmd && k.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return; }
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
  const vs = viewStep;
  viewStep = null; // thumbnail shows the whole build, not the photo-step preview
  syncWorld();
  renderer.render(scene, camera);
  viewStep = vs;
  const src = renderer.domElement, c = document.createElement('canvas');
  c.width = 320; c.height = 240;
  const s = Math.min(src.width / 4, src.height / 3);
  c.getContext('2d').drawImage(src, (src.width - 4 * s) / 2, (src.height - 3 * s) / 2, 4 * s, 3 * s, 0, 0, 320, 240);
  build.thumb = c.toDataURL('image/jpeg', 0.7);
  persist();
}
$('#edHome').onclick = () => { leaveEditor(); go('home'); };
$('#edPlay').onclick = () => {
  if (floating.size && !confirm(`공중에 뜬 블록이 ${floating.size}개 있어요. 그래도 볼까요?`)) return;
  leaveEditor(); openPlayer(false);
};

// palette
$('#palToggle').onclick = () => {
  if (isPhone) return openDrawer(null); // phone: the header is the sheet's grab handle
  const c = $('#palette').classList.toggle('collapsed');
  $('#palToggle').textContent = c ? '부품 고르기 ▴' : '부품 고르기 ▾';
  resize();
};
$('#helpBtn').onclick = () => (isPhone ? openDrawer(drawer === 'menu' ? null : 'menu') : $('#helpPop').classList.toggle('hidden'));
$('#helpPop').onclick = () => $('#helpPop').classList.add('hidden');
$('#palette .tabs').onclick = e => {
  if (!e.target.dataset.tab) return;
  tab = e.target.dataset.tab;
  if (tab !== 'group' && tab !== 'link') partTab = tab;
  renderPalette();
};
function partButton(p) {
  const b = document.createElement('button');
  b.className = 'part' + (p.id === curPartId ? ' on' : '');
  b.innerHTML = '<img alt=""><span></span>';
  b.querySelector('img').src = partIcon(p, p.color || curColor);
  b.querySelector('span').textContent = p.custom ? p.name : sizeLabel(p);
  b.onclick = () => {
    if (tool === 'select' && selected.size) { curPartId = p.id; swapPart(p.id); renderPalette(); return; } // swap, don't pick
    curPartId = p.id;
    if (p.color) curColor = p.color;
    if (tool !== 'place') setTool('place');
    pendingPartChanged();
    renderPalette();
    if (isPhone) openDrawer(null);
  };
  return b;
}
function pickColor(hex) {
  curColor = hex;
  if (tool === 'select' && selected.size) {
    const idx = L.linkExpand(build.bricks, build.links, selIdx(), 'color').filter(i => build.bricks[i].color !== hex);
    if (idx.length) commit(() => idx.forEach(i => { build.bricks[i] = { ...build.bricks[i], color: hex }; }));
  }
  pendingPartChanged();
  renderPalette();
}
function renderPalette() {
  document.querySelectorAll('#palette .tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
  document.querySelectorAll('#sheetTabs button').forEach(x => x.classList.toggle('on', x.dataset.st === sheet));
  const cur = getPart(curPartId) || getPart('brick-2x4'), dock = $('#dock'); // phone dock: current part + colour
  dock.querySelector('img').src = partIcon(cur, cur.kind === 'box' ? cur.color : curColor);
  dock.querySelector('i').style.background = curColor;
  dock.querySelector('span').textContent = cur.name;
  const grid = $('#partGrid');
  grid.innerHTML = '';
  if (tab === 'group') renderGroups(grid);
  else if (tab === 'link') renderLinks(grid);
  else if (tab === 'mine') {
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
    const kinds = { tile: ['tile', 'slope'], round: ['rbrick', 'rplate', 'rtile'] }[tab] || [tab];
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
function pick(e, skip = []) {
  setRay(e);
  scene.updateMatrixWorld(); // meshes rebuilt by syncWorld since the last frame
  return ray.intersectObjects([base.top, ...world.children.filter(m => !skip.includes(m))], false)[0] || null;
}
function endDrag(apply) {
  const d = edDrag;
  edDrag = null;
  if (d.kind === 'brick') {
    ghost.visible = false;
    if (apply && d.moved && d.ok) commit(() => d.idxs.forEach((i, j) => { build.bricks[i] = d.moved[j]; }));
    else if (d.moved !== undefined) syncWorld(); // put dragged meshes back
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
  } else if (tool === 'select' && selected.size) {
    const mesh = pick(e)?.object;
    if (mesh?.userData.idx !== undefined && selected.has(mesh.userData.idx)) {
      edDrag = { kind: 'brick', start, idx: mesh.userData.idx, idxs: selIdx(), meshes: world.children.filter(m => selected.has(m.userData.idx)) };
    }
  }
  if (edDrag) controls.enabled = false;
}, true);
view.addEventListener('pointermove', e => {
  if (mode !== 'editor') return;
  if (tap && e.pointerId === tap.id && Math.hypot(e.clientX - tap.x0, e.clientY - tap.y0) > 10) tap.moved = true;
  if (!edDrag || e.pointerId !== edDrag.start.pointerId || !tap?.moved) return;
  edDrag.start.x = e.clientX; edDrag.start.y = e.clientY;
  if (edDrag.kind === 'ghost') { const hit = pick(e); if (hit) pendingAt(hit); return; }
  // the selection follows the finger; where it can't go it stays put and a red ghost of the grabbed brick shows the spot
  const d = edDrag, hit = pick(e, d.meshes), b = build.bricks[d.idx];
  if (!hit) { ghost.visible = false; d.moved = null; return; }
  const c = snapFor(hit, b), dx = c.x - b.x, dz = c.z - b.z;
  let dy = c.y - b.y;
  if (hit.object.userData.base) { // on the floor the selection's lowest brick (not the grabbed one) lands on the ground
    const rest = build.bricks.filter((_, i) => !selected.has(i));
    dy = rest.length || build.size ? L.groundLevel(rest, build.size) - Math.min(...d.idxs.map(i => build.bricks[i].y)) : 0;
    c.y = b.y + dy;
  }
  d.moved = d.idxs.map(i => L.shifted(build.bricks[i], dx, dy, dz));
  d.ok = L.validMove(build.bricks, d.idxs, d.moved, getPart, build.size);
  const lift = d.ok ? 0 : L.nextFit(build.bricks, d.idxs, d.moved, 1, getPart, build.size);
  if (lift) { d.moved = d.moved.map(b => L.shifted(b, 0, lift, 0)); dy += lift; d.ok = true; }
  for (const m of d.meshes) placeObj(m, d.ok ? L.shifted(m.userData.brick, dx, dy, dz) : m.userData.brick, getPart(m.userData.brick.partId));
  if (d.ok) ghost.visible = false; else showGhost(c, getPart(b.partId), false);
});
// Select tool tap (Figma-like): a brick selects its outermost group; tapping inside the current selection (or a quick
// double tap) goes one group deeper, down to the single brick; tapping a selected brick at the last level removes it.
// A double tap only changes the tapped unit, so single bricks from different groups can be gathered.
// Tapping an unselected brick adds its outermost group that doesn't overlap the selection, so several groups can be gathered.
function handleTap(e) {
  const hit = pick(e);
  if (tool === 'place') { if (hit) pendingAt(hit); return; }
  const i = hit?.object.userData.idx;
  if (i === undefined) { selected = new Set(); lastTap = null; return syncWorld(); }
  const levels = L.selectLevels(build.bricks, build.groups, i), now = performance.now();
  const same = lv => lv.length === selected.size && lv.every(j => selected.has(j));
  let k;
  if (lastTap?.i === i && lastTap.k >= 0 && now - lastTap.t < 350) { // double tap: swap that unit for its next level, keep the rest
    levels[lastTap.k].forEach(j => selected.delete(j));
    levels[k = Math.min(lastTap.k + 1, levels.length - 1)].forEach(j => selected.add(j));
  }
  else if (!selected.has(i)) { // add its largest unit that doesn't overlap the selection (siblings inside an opened group)
    k = levels.findIndex(lv => !lv.some(j => selected.has(j)));
    levels[k].forEach(j => selected.add(j));
  } else {
    const cur = levels.findIndex(same);
    if (cur >= 0 && cur < levels.length - 1) selected = new Set(levels[k = cur + 1]);
    else { k = -1; levels.find(lv => lv.every(j => selected.has(j))).forEach(j => selected.delete(j)); }
  }
  lastTap = { i, t: now, k };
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

// ---------- select all, groups, links, part swap ----------
function selectWith(idxs) {
  if (tool !== 'select') setTool('select');
  selected = new Set(idxs);
  syncWorld();
}
function selectAll() { if (build.bricks.length) selectWith(build.bricks.map((_, i) => i)); }
$('#allBtn').onclick = selectAll;
$('#floatPill').onclick = () => selectWith(floating);
function groupSel() {
  const name = L.nextName(build.groups, '그룹');
  commit(() => Object.assign(build, L.makeGroup(build.bricks, build.groups, selIdx(), uid(), name)));
  toast(`"${name}"(으)로 묶었어요`);
}
function linkSel() { // joins the link one of the selected bricks already has, else makes a new one
  const old = selIdx().map(i => build.bricks[i].link).find(Boolean);
  const id = old || uid();
  commit(() => {
    if (!old) build.links.push({ id, name: L.nextName(build.links, '연결'), color: true, shape: true });
    selIdx().forEach(i => { build.bricks[i] = { ...build.bricks[i], link: id }; });
  });
  toast(old ? '연결에 더했어요' : '속성을 연결했어요 (색·모양)');
}
function unlinkSel() {
  commit(() => selIdx().forEach(i => { const { link, ...b } = build.bricks[i]; build.bricks[i] = b; }));
  toast('연결에서 뺐어요');
}
function swapPart(partId) {
  const r = L.swapParts(build.bricks, L.linkExpand(build.bricks, build.links, selIdx(), 'shape'), partId, getPart, build.size);
  const changed = r.bricks.some((b, i) => b !== build.bricks[i]);
  if (changed) commit(() => { build.bricks = r.bricks; });
  toast(r.skipped ? `${r.skipped}개는 자리가 없어 못 바꿨어요` : changed ? '부품을 바꿨어요' : '이미 같은 부품이에요');
}
function listRow(cls, html) {
  const row = document.createElement('div');
  row.className = 'lrow ' + cls;
  row.innerHTML = html;
  return row;
}
function renderGroups(grid) {
  const G = build.groups;
  if (!G.length) grid.append(listRow('hint', '블록을 2개 이상 고르고 "그룹으로 묶기"를 눌러 보세요'));
  const add = (parent, depth) => G.filter(g => (g.parent ?? null) === parent).forEach(g => {
    const kids = G.some(c => c.parent === g.id);
    const row = listRow('', `<button data-a="open" class="mini"${kids ? '' : ' style="visibility:hidden"'}>${g.open === false ? '▸' : '▾'}</button>
      <button data-a="sel" class="name"></button><button data-a="eye" class="mini" aria-label="보이기/숨기기">${g.hidden ? '🙈' : '👁'}</button>
      <button data-a="ren" class="mini" aria-label="이름 바꾸기">✎</button><button data-a="ungroup" class="mini">풀기</button>`);
    row.style.paddingLeft = depth * 14 + 'px';
    row.querySelector('.name').textContent = `${g.name} · ${L.groupMembers(build.bricks, G, g.id).length}`;
    row.classList.toggle('off', !!g.hidden);
    row.onclick = e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'open' && kids) { g.open = g.open === false; persist(); renderPalette(); } // view state: not an undo step
      if (a === 'sel') selectWith(L.groupMembers(build.bricks, G, g.id));
      if (a === 'eye') { selected = new Set(); commit(() => { build.groups = G.map(x => (x === g ? { ...g, hidden: !g.hidden } : x)); }); }
      if (a === 'ren') { const n = prompt('그룹 이름', g.name); if (n?.trim()) commit(() => { build.groups = G.map(x => (x === g ? { ...g, name: n.trim() } : x)); }); }
      if (a === 'ungroup') commit(() => Object.assign(build, L.ungroup(build.bricks, G, g.id)));
    };
    grid.append(row);
    if (g.open !== false) add(g.id, depth + 1);
  });
  add(null, 0);
  const loose = build.bricks.filter(b => !b.g).length;
  if (G.length && loose) grid.append(listRow('hint', `그룹 없는 블록 ${loose}개`));
}
function renderLinks(grid) {
  if (!build.links.length) grid.append(listRow('hint', '블록을 고르고 "속성 연결하기"를 누르면 색·모양이 함께 바뀌어요'));
  for (const l of build.links) {
    const members = build.bricks.map((b, i) => i).filter(i => build.bricks[i].link === l.id);
    const row = listRow('link', `<span class="dot"></span><button data-a="sel" class="name"></button>
      <button data-a="color" class="mini">색</button><button data-a="shape" class="mini">모양</button>
      <button data-a="ren" class="mini" aria-label="이름 바꾸기">✎</button><button data-a="unlink" class="mini">풀기</button>`);
    row.querySelector('.dot').style.background = build.bricks[members[0]]?.color || '#ccc';
    row.querySelector('.name').textContent = `${l.name} · ${members.length}개`;
    row.querySelector('[data-a="color"]').classList.toggle('on', !!l.color);
    row.querySelector('[data-a="shape"]').classList.toggle('on', !!l.shape);
    const set = patch => commit(() => { build.links = build.links.map(x => (x === l ? { ...l, ...patch } : x)); });
    row.onclick = e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'sel') selectWith(members);
      if (a === 'color' || a === 'shape') set({ [a]: !l[a] });
      if (a === 'ren') { const n = prompt('연결 이름', l.name); if (n?.trim()) set({ name: n.trim() }); }
      if (a === 'unlink') commit(() => { build.links = build.links.filter(x => x !== l); });
    };
    grid.append(row);
  }
}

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
  img.onerror = () => warn('사진을 열지 못했어요. 다른 사진을 골라 주세요.');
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
  if (L.isRound(reg.kind)) reg.d = reg.w;
  for (const s of document.querySelectorAll('.stepper')) s.querySelector('b').textContent = reg[s.dataset.k];
  show($('.stepper[data-k="h"]'), reg.kind === 'box');
  if (!reg.nameTouched) $('#regName').value = L.defaultName(cname, reg.kind, reg.w, reg.d);
}
$('#regKind').onclick = e => { if (e.target.dataset.kind) { reg.kind = e.target.dataset.kind; renderReg(); } };
for (const s of document.querySelectorAll('.stepper')) {
  const [minus, plus] = s.querySelectorAll('button'), k = s.dataset.k;
  const min = () => (k === 'd' && reg.kind === 'slope' ? 2 : 1);
  const set = v => { reg[k] = v; if (k === 'd' && L.isRound(reg.kind)) reg.w = v; renderReg(); };
  minus.onclick = () => set(Math.max(min(), reg[k] - 1));
  plus.onclick = () => set(Math.min(16, reg[k] + 1));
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
  for (const b of used) { b.bricks = b.bricks.filter(x => x.partId !== p.id); if (!b.photoSteps?.length) b.bricks = L.compactSteps(b.bricks); }
  persist();
  if (curPartId === p.id) curPartId = 'brick-2x4';
  build ? openEditor(build) : go('home');
};

// ---------- 설명서 사진: pane beside the 3D view (photo step k ↔ brick step k-1) ----------
// Photos are a temporary aid for the grown-up only: the player never shows them. Photo add/delete/reorder are not undo steps.
// later: parts recommendation from a photo can hang off build.photoSteps[i] (e.g. {id, parts}).
const photoMode = () => !!build?.photoSteps?.length;
// build.photoBase = how many steps come before photo 1 ("시작 블록": bricks that were there before the photos).
const photoStep = () => (build.photoBase || 0) + build.photoAt; // the brick step of the shown photo
function moveToBase(idxs) {
  const r = L.toBase(build.bricks, idxs, build.photoBase || 0);
  if (!r) return toast('이미 시작 블록이에요');
  selected = new Set();
  commit(() => { build.bricks = r.bricks; build.photoBase = r.base; });
  toast(`블록 ${r.moved}개를 시작 블록으로 옮겼어요`);
}
let photoFold = false;
function setPhoto(i) {
  build.photoAt = Math.max(0, Math.min(build.photoSteps.length - 1, i));
  viewStep = photoStep() + 1; // preview up to this photo's step, its bricks highlighted, later ones hidden
  selected = new Set();
  persist();
  syncWorld();
  updateStepUI();
  renderPhotoPane();
}
async function renderPhotoPane() {
  const on = mode === 'editor' && photoMode(), ed = $('#editor');
  ed.classList.toggle('photo-on', on && !photoFold);
  ed.classList.toggle('photo-fold', on && photoFold);
  show($('#photoPane'), on && !photoFold);
  show($('#photoTab'), on && photoFold);
  show($('#phMenu'), false);
  document.querySelectorAll('#mPhoto .pm').forEach(b => show(b, photoMode()));
  resize(); // .stage changed size: re-centre the 3D view in it
  if (!on) return;
  const k = build.photoAt, N = build.photoSteps.length, id = build.photoSteps[k].id, last = k === N - 1;
  $('#phCount').textContent = `사진 ${k + 1} / ${N}`;
  $('#phPrev').disabled = k === 0;
  $('#phNext').textContent = last ? '다 만들었어요 ✓' : '▶';
  $('#phNext').classList.toggle('primary', last);
  const url = await photoUrl(id);
  if (build?.photoSteps?.[build.photoAt]?.id !== id) return; // moved on while loading
  $('#phImg').src = url || '';
  show($('#phImg'), !!url);
  show($('#phMissing'), !url);
}
$('#phPrev').onclick = () => setPhoto(build.photoAt - 1);
$('#phNext').onclick = () => (build.photoAt === build.photoSteps.length - 1 ? finishPhotos() : setPhoto(build.photoAt + 1));
$('#phMenuBtn').onclick = () => $('#phMenu').classList.toggle('hidden');
$('#phMenu').onclick = e => {
  const m = e.target.closest('[data-m]')?.dataset.m;
  show($('#phMenu'), false);
  if (m === 'add') openPhotoImport();
  if (m === 'manage') openManager();
  if (m === 'base') moveToBase(build.bricks.map((_, i) => i));
  if (m === 'fold') { photoFold = true; renderPhotoPane(); }
  if (m === 'finish') finishPhotos();
};
$('#photoTab').onclick = () => { photoFold = false; renderPhotoPane(); };
$('#phFold').onclick = () => { photoFold = true; renderPhotoPane(); };
$('#phBig').onclick = () => { $('#phBig').textContent = $('#photoPane').classList.toggle('big') ? '작게' : '크게'; };
$('#photoBtn').onclick = () => openPhotoImport();
// full screen: tap toggles 2× (shortcut: no pinch zoom, the page blocks it; upgrade to a pinch handler if 2× is not enough)
$('#phImg').onclick = () => {
  $('#phFull img').src = $('#phImg').src;
  $('#phFull').classList.remove('zoom');
  show($('#phFull'), true);
};
$('#phFull img').onclick = () => $('#phFull').classList.toggle('zoom');
$('#phFullClose').onclick = () => show($('#phFull'), false);

function photosGone() { // last photo removed: back to normal steps (compacted)
  delete build.photoSteps; delete build.photoAt; delete build.photoBase;
  viewStep = null;
  photoFold = false;
  afterChange();
  renderPhotoPane();
}
function finishPhotos() {
  if (!confirm('3D 설명서를 다 만들었나요? 사진 설명서를 지울게요. (3D 설명서는 그대로 남아요)')) return;
  const ids = build.photoSteps.map(p => p.id);
  photosGone();
  dropPhotos(ids);
  toast('사진을 지웠어요');
}

// manager: reorder / delete photos; the linked bricks move with their photo. Clears undo, since undo can't restore photos.
function photoEdit(fn) {
  fn();
  undoStack = []; redoStack = [];
  if (!build.photoSteps.length) return photosGone();
  build.photoAt = Math.min(build.photoAt, build.photoSteps.length - 1);
  afterChange();
  renderPhotoPane();
}
function openManager() { renderManager(); show($('#phMgr'), true); }
$('#phMgrClose').onclick = () => show($('#phMgr'), false);
function renderManager() {
  const list = $('#phMgrList'), ps = build.photoSteps || [], base = build.photoBase || 0;
  list.innerHTML = ps.length ? '' : '<p class="hint">사진이 없어요</p>';
  ps.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'mrow';
    row.innerHTML = `<img alt=""><b>${i + 1}단계</b><button data-a="up" aria-label="위로">↑</button><button data-a="down" aria-label="아래로">↓</button><button data-a="del" class="danger">지우기</button>`;
    photoUrl(p.id).then(u => { if (u) row.querySelector('img').src = u; });
    row.querySelector('[data-a="up"]').disabled = i === 0;
    row.querySelector('[data-a="down"]').disabled = i === ps.length - 1;
    row.onclick = e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'up' || a === 'down') {
        const j = a === 'up' ? i - 1 : i + 1;
        photoEdit(() => {
          [ps[i], ps[j]] = [ps[j], ps[i]];
          build.bricks = L.swapSteps(build.bricks, base + i, base + j);
          if (build.photoAt === i) build.photoAt = j; else if (build.photoAt === j) build.photoAt = i;
        });
      }
      if (a === 'del') {
        const n = build.bricks.filter(b => b.step === base + i).length;
        if (!confirm(n ? `${i + 1}단계 사진을 지울까요? 이 단계 블록 ${n}개는 ${i ? '앞 단계와' : base ? '시작 블록과' : '다음 단계와'} 합쳐져요.` : `${i + 1}단계 사진을 지울까요?`)) return;
        photoEdit(() => {
          ps.splice(i, 1);
          build.bricks = L.dropStep(build.bricks, base + i);
          if (build.photoAt > i) build.photoAt--;
        });
        dropPhotos([p.id]);
      }
      if (a) renderManager();
    };
    list.append(row);
  });
}

// ---------- 설명서 사진: import (one page at a time: straighten → clean up → cut into steps) ----------
const imp = { files: [], total: 0, pdf: null, src: null, corners: null, page: null, view: null, rects: [], sel: -1, undo: [], z: 1, tx: 0, ty: 0, firstNew: 0, stage: 'pick' };
const impCanvas = $('#impCanvas');
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
function openPhotoImport() {
  Object.assign(imp, { files: [], total: 0, pdf: null, src: null, page: null, view: null, rects: [], sel: -1, firstNew: build.photoSteps?.length || 0 });
  $('#impAuto').checked = true;
  impStage('pick');
  go('photoImp');
}
function impStage(st) {
  imp.stage = st;
  show($('#impPick'), st === 'pick');
  show($('#impPdf'), st === 'pdf');
  show($('#impRedo'), !imp.pdf); // PDF pages are already flat: no straighten step
  show($('#impStraightBar'), st === 'straight');
  show($('#impCutBar'), st === 'cut');
  show($('#impWrap'), st !== 'pick' && st !== 'pdf');
  show($('#impHandles'), st === 'straight');
  show($('#impRects'), st === 'cut');
  show($('#impCount'), st !== 'pick' && st !== 'pdf');
  $('#impMore').classList.remove('open');
  fitImp();
}
function closeImport() {
  imp.pdf?.doc.destroy();
  imp.pdf = null;
  $('#impPdfGrid').innerHTML = '';
  const added = (build.photoSteps?.length || 0) > imp.firstNew;
  if (added) { build.photoAt = imp.firstNew; photoFold = false; persist(); }
  openEditor(build);
  if (added && !imp.firstNew && build.photoBase) toast('원래 있던 블록은 사진 1 앞의 시작 블록으로 두었어요');
}
$('#impBack').onclick = closeImport;
$('#impFile').onchange = e => {
  imp.files = [...e.target.files];
  imp.total = imp.files.length;
  e.target.value = '';
  nextFile();
};
async function nextFile() {
  if (imp.pdf) return nextPdfPage();
  const f = imp.files.shift();
  if (!f) return closeImport();
  $('#impCount').textContent = `사진 ${imp.total - imp.files.length} / ${imp.total}`;
  const url = URL.createObjectURL(f), img = new Image();
  try { img.src = url; await img.decode(); } catch {
    URL.revokeObjectURL(url);
    warn('사진을 열지 못했어요. 다른 사진을 골라 주세요.');
    const none = !imp.files.length && (build.photoSteps?.length || 0) === imp.firstNew;
    return none ? impStage('pick') : nextFile(); // nothing usable: stay here so another photo can be picked
  }
  const s = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight)); // work on a downscaled copy
  const W = Math.round(img.naturalWidth * s), H = Math.round(img.naturalHeight * s);
  imp.src = canvasOf(W, H);
  imp.src.getContext('2d').drawImage(img, 0, 0, W, H);
  URL.revokeObjectURL(url);
  imp.corners = [[0, 0], [W, 0], [W, H], [0, H]];
  zoomReset();
  impStage('straight');
  drawStraight();
}

// PDF 불러오기: pdf.js is loaded from the CDN only when a PDF is picked. Pages are rendered one at a time
// (thumbnails sequentially, then each chosen page at ~1800px) so a 100-page manual fits in iPad Safari memory.
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
let pdfjs = null;
$('#impPdfFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  show($('#impLoading'), true);
  try {
    if (!pdfjs) {
      const m = await import(PDFJS + 'pdf.min.mjs');
      m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
      pdfjs = m;
    }
  } catch { show($('#impLoading'), false); return warn('PDF 도구를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요.'); }
  let doc;
  try { doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise; }
  catch (err) {
    return warn(err?.name === 'PasswordException' ? '암호가 걸린 PDF는 열 수 없어요. 암호 없는 PDF를 골라 주세요.' : 'PDF를 열지 못했어요. 파일이 망가졌거나 PDF가 아닐 수 있어요.');
  } finally { show($('#impLoading'), false); }
  if (imp.stage !== 'pick') return doc.destroy(); // left the screen while loading
  imp.pdf = { doc, sel: new Set(Array.from({ length: doc.numPages }, (_, i) => i + 1)), pages: [] }; // all pages selected; parent taps covers/ads off
  const grid = $('#impPdfGrid');
  grid.innerHTML = '';
  for (let n = 1; n <= doc.numPages; n++) {
    const el = document.createElement('button');
    el.className = 'pg on';
    el.dataset.n = n;
    el.innerHTML = `<i></i><b>${n}</b>`;
    grid.append(el);
  }
  pdfCount();
  impStage('pdf');
  const me = imp.pdf;
  for (let n = 1; n <= doc.numPages; n++) {
    if (imp.pdf !== me || imp.stage !== 'pdf') return;
    try { grid.children[n - 1].firstChild.replaceWith(await renderPdfPage(n, 240)); } catch { /* keep the blank tile */ }
  }
};
async function renderPdfPage(n, long) {
  const page = await imp.pdf.doc.getPage(n), v1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: long / Math.max(v1.width, v1.height) });
  const c = canvasOf(Math.round(vp.width), Math.round(vp.height));
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  page.cleanup();
  return c;
}
function pdfCount() {
  const k = imp.pdf.sel.size;
  $('#impPdfN').textContent = `${k} / ${imp.pdf.doc.numPages}쪽 골랐어요`;
  $('#impPdfNext').disabled = !k;
}
$('#impPdfGrid').onclick = e => {
  const el = e.target.closest('.pg');
  if (!el) return;
  const n = +el.dataset.n, sel = imp.pdf.sel;
  sel.has(n) ? sel.delete(n) : sel.add(n);
  el.classList.toggle('on', sel.has(n));
  pdfCount();
};
const pdfSelectAll = on => {
  imp.pdf.sel = new Set(on ? Array.from({ length: imp.pdf.doc.numPages }, (_, i) => i + 1) : []);
  $('#impPdfGrid').querySelectorAll('.pg').forEach(el => el.classList.toggle('on', on));
  pdfCount();
};
$('#impPdfAll').onclick = () => pdfSelectAll(true);
$('#impPdfNone').onclick = () => pdfSelectAll(false);
$('#impPdfNext').onclick = () => {
  imp.pdf.pages = [...imp.pdf.sel].sort((a, b) => a - b);
  imp.total = imp.pdf.pages.length;
  $('#impPdfGrid').innerHTML = ''; // drop thumbnails
  $('#impPdfN').textContent = '페이지를 여는 중이에요…';
  $('#impPdfNext').disabled = true;
  $('#impAuto').checked = false; // clean digital art: no auto-correct by default
  nextPdfPage();
};
async function nextPdfPage() {
  const n = imp.pdf.pages.shift();
  if (!n) return closeImport();
  $('#impCount').textContent = `페이지 ${imp.total - imp.pdf.pages.length} / ${imp.total}`;
  for (const c of [imp.page, imp.view]) if (c) c.width = c.height = 0; // free the last page now, not at GC time
  imp.page = imp.view = null;
  let c;
  try { c = await renderPdfPage(n, 1800); } catch { warn(`${n}쪽을 그리지 못했어요. 다음 페이지로 넘어갈게요.`); return nextPdfPage(); }
  if (!imp.pdf) return; // left while rendering
  toCut(c);
}
$('#impSkip').onclick = () => nextFile();
const impBox = $('.impbox');
const zoomReset = () => Object.assign(imp, { z: 1, tx: 0, ty: 0 });
function fitImp() { // the picture gets all the room below the header (phone: above the fixed button bar)
  const on = imp.stage === 'straight' || imp.stage === 'cut';
  $('#photoImp').classList.toggle('fit', on);
  if (!on) return void (impBox.style.height = '');
  const bar = isPhone ? $('#impStraightBar').offsetHeight + $('#impCutBar').offsetHeight : 0;
  $('#photoImp').scrollTop = 0;
  impBox.style.height = Math.max(160, innerHeight - impBox.getBoundingClientRect().top - bar) + 'px';
  placeImp();
}
function placeImp() { // canvas CSS size and position from the fitted size, imp.z (pinch) and imp.tx/ty (offset from the centre)
  const c = impCanvas, W = impBox.clientWidth, H = impBox.clientHeight, pad = imp.stage === 'straight' ? 28 : 10;
  const s = Math.min((W - 2 * pad) / c.width, (H - 2 * pad) / c.height) * imp.z, w = c.width * s, h = c.height * s;
  const lim = (v, size, room) => { const m = Math.max(0, (size + 2 * pad - room) / 2); return Math.min(m, Math.max(-m, v)); };
  imp.tx = lim(imp.tx, w, W); imp.ty = lim(imp.ty, h, H);
  Object.assign(c.style, { width: w + 'px', height: h + 'px' });
  Object.assign($('#impWrap').style, { left: (W - w) / 2 + imp.tx + 'px', top: (H - h) / 2 + imp.ty + 'px' });
}
// two fingers = zoom and move; seen in the capture phase, so the one-finger tools below never get a second finger
const impPts = new Map();
let pinch = null;
const pinchNow = () => {
  const [a, b] = [...impPts.values()], r = impBox.getBoundingClientRect();
  return { d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2 - r.left - r.width / 2, y: (a.y + b.y) / 2 - r.top - r.height / 2 };
};
impBox.addEventListener('pointerdown', e => {
  impPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (impPts.size === 1) return;
  e.stopPropagation();
  if (impPts.size > 2) return;
  handleDrag = null;
  if (rectDrag) { imp.rects = rectDrag.before; imp.sel = rectDrag.sel; rectDrag = null; renderRects(); }
  impBox.setPointerCapture(e.pointerId);
  const n = pinchNow();
  pinch = { d: n.d / imp.z, px: (n.x - imp.tx) / imp.z, py: (n.y - imp.ty) / imp.z };
}, true);
impBox.addEventListener('pointermove', e => {
  if (!impPts.has(e.pointerId)) return;
  impPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!pinch) return;
  e.stopPropagation();
  if (impPts.size !== 2) return;
  const n = pinchNow();
  imp.z = Math.min(6, Math.max(1, n.d / pinch.d));
  imp.tx = n.x - pinch.px * imp.z; imp.ty = n.y - pinch.py * imp.z;
  placeImp();
}, true);
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => {
  impPts.delete(e.pointerId);
  if (!impPts.size) pinch = null; // the finger left over after a pinch does nothing
}, true);
function drawStraight() {
  const { src, corners: q } = imp, ctx = impCanvas.getContext('2d');
  if (impCanvas.width !== src.width || impCanvas.height !== src.height) { impCanvas.width = src.width; impCanvas.height = src.height; }
  ctx.drawImage(src, 0, 0);
  ctx.lineWidth = Math.max(3, src.width / 300);
  ctx.strokeStyle = '#1f6feb';
  ctx.beginPath();
  q.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  $('#impHandles').querySelectorAll('i').forEach((h, k) => {
    h.style.left = q[k][0] / src.width * 100 + '%';
    h.style.top = q[k][1] / src.height * 100 + '%';
  });
  fitImp();
}
let handleDrag = null;
$('#impHandles').addEventListener('pointerdown', e => {
  const h = e.target.closest('i');
  if (!h) return;
  h.setPointerCapture(e.pointerId);
  handleDrag = { id: e.pointerId, k: +h.dataset.k };
});
$('#impHandles').addEventListener('pointermove', e => {
  if (!handleDrag || e.pointerId !== handleDrag.id) return;
  const r = impCanvas.getBoundingClientRect(), W = imp.src.width, H = imp.src.height;
  imp.corners[handleDrag.k] = [Math.min(W, Math.max(0, (e.clientX - r.left) / r.width * W)), Math.min(H, Math.max(0, (e.clientY - r.top) / r.height * H))];
  drawStraight();
});
$('#impHandles').addEventListener('pointerup', () => { handleDrag = null; });
$('#impHandles').addEventListener('pointercancel', () => { handleDrag = null; });

// Perspective warp of the 4 corners into a rectangle: inverse mapping (output pixel → source) with bilinear sampling.
function warp(src, q) {
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = (len(q[0], q[1]) + len(q[3], q[2])) / 2, H = (len(q[0], q[3]) + len(q[1], q[2])) / 2;
  const s = Math.min(1, 1800 / Math.max(W, H));
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));
  const h = L.homography([[0, 0], [W, 0], [W, H], [0, H]], q);
  const sw = src.width, sh = src.height, sd = src.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = new ImageData(W, H), od = out.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x + 0.5, Y = y + 0.5, w = h[6] * X + h[7] * Y + h[8];
    const u = Math.min(sw - 1.001, Math.max(0, (h[0] * X + h[1] * Y + h[2]) / w - 0.5));
    const v = Math.min(sh - 1.001, Math.max(0, (h[3] * X + h[4] * Y + h[5]) / w - 0.5));
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = (y0 * sw + x0) * 4, j = i + sw * 4, o = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) {
      const top = sd[i + c] + (sd[i + 4 + c] - sd[i + c]) * fx, bot = sd[j + c] + (sd[j + 4 + c] - sd[j + c]) * fx;
      od[o + c] = top + (bot - top) * fy;
    }
    od[o + 3] = 255;
  }
  const c = canvasOf(W, H);
  c.getContext('2d').putImageData(out, 0, 0);
  return c;
}
// 자동 보정: per-channel levels (1% → black, 95% → white: the paper is the bright bulk), then near-white → pure white.
function autoLevels(c) {
  const ctx = c.getContext('2d'), img = ctx.getImageData(0, 0, c.width, c.height), d = img.data, n = d.length / 4;
  const luts = [0, 1, 2].map(ch => {
    const hist = new Uint32Array(256);
    for (let i = ch; i < d.length; i += 4) hist[d[i]]++;
    const at = p => { let acc = 0; for (let v = 0; v < 256; v++) if ((acc += hist[v]) >= p * n) return v; return 255; };
    const lo = at(0.01), hi = Math.max(lo + 1, at(0.95));
    return Uint8ClampedArray.from({ length: 256 }, (_, v) => (v - lo) * 255 / (hi - lo));
  });
  for (let i = 0; i < d.length; i += 4) {
    const r = luts[0][d[i]], g = luts[1][d[i + 1]], b = luts[2][d[i + 2]];
    if (r > 232 && g > 232 && b > 232) d[i] = d[i + 1] = d[i + 2] = 255;
    else { d[i] = r; d[i + 1] = g; d[i + 2] = b; }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function rotated(c) { // 90° clockwise
  const r = canvasOf(c.height, c.width), ctx = r.getContext('2d');
  ctx.translate(c.height, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(c, 0, 0);
  return r;
}
function toCut(page) {
  imp.page = page;
  imp.rects = []; imp.sel = -1; imp.undo = [];
  zoomReset();
  impStage('cut');
  drawCut();
}
$('#impFlat').onclick = () => toCut(warp(imp.src, imp.corners));
$('#impAsIs').onclick = () => toCut(imp.src);
$('#impRedo').onclick = () => { zoomReset(); impStage('straight'); drawStraight(); };
$('#impRot').onclick = () => toCut(rotated(imp.page));
$('#impAuto').onchange = () => drawCut();
function drawCut() {
  const p = imp.page, v = canvasOf(p.width, p.height);
  v.getContext('2d').drawImage(p, 0, 0);
  imp.view = $('#impAuto').checked ? autoLevels(v) : v;
  impCanvas.width = p.width; impCanvas.height = p.height;
  impCanvas.getContext('2d').drawImage(imp.view, 0, 0);
  renderRects();
  fitImp();
}
function renderRects(extra) {
  const layer = $('#impRects');
  layer.innerHTML = '';
  [...imp.rects, ...(extra ? [extra] : [])].forEach((r, i) => {
    const el = document.createElement('div');
    Object.assign(el.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
    el.dataset.i = i;
    el.classList.toggle('on', i === imp.sel);
    el.innerHTML = `<b>${i + 1}</b>` + (i === imp.sel ? '<button class="x" aria-label="네모 지우기">✕</button><i data-h="tl"></i><i data-h="tr"></i><i data-h="bl"></i><i data-h="br"></i>' : '');
    layer.append(el);
  });
  $('#impDel').disabled = imp.sel < 0;
  $('#impUndo').disabled = !imp.undo.length;
}
// One finger: on the picked rectangle's corner = resize, on a rectangle = move, elsewhere = draw a new one. A tap picks or unpicks.
let rectDrag = null;
const MIN_RECT = 0.03;
const relPos = e => { const r = impCanvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
const clamp01 = v => Math.min(1, Math.max(0, v));
impBox.addEventListener('pointerdown', e => {
  if (imp.stage !== 'cut' || e.button) return;
  impBox.setPointerCapture(e.pointerId);
  const h = e.target.closest('[data-h]')?.dataset.h, el = e.target.closest('[data-i]');
  rectDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, p0: relPos(e), h, i: el ? +el.dataset.i : -1, del: !!e.target.closest('.x'), before: imp.rects.slice(), sel: imp.sel, moved: false, rect: null };
});
impBox.addEventListener('pointermove', e => {
  const d = rectDrag;
  if (!d || e.pointerId !== d.id) return;
  if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) return;
  d.moved = true;
  const [x1, y1] = relPos(e), [x0, y0] = d.p0;
  if (d.i < 0) {
    const [ax, ay, bx, by] = [x0, y0, x1, y1].map(clamp01);
    d.rect = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    imp.sel = -1;
    return renderRects(d.rect);
  }
  const o = d.before[d.i], dx = x1 - x0, dy = y1 - y0;
  imp.sel = d.i;
  imp.rects[d.i] = d.h ? L.resizeRect(o, d.h, dx, dy, MIN_RECT) : { ...o, x: Math.min(1 - o.w, Math.max(0, o.x + dx)), y: Math.min(1 - o.h, Math.max(0, o.y + dy)) };
  renderRects();
});
function rectEnd(e) {
  const d = rectDrag;
  if (!d || e.pointerId !== d.id) return;
  rectDrag = null;
  const remember = () => imp.undo.push(d.before);
  if (e.type === 'pointercancel') { imp.rects = d.before; imp.sel = d.sel; }
  else if (d.moved && d.i >= 0) remember();
  else if (d.moved) { if (d.rect.w > MIN_RECT && d.rect.h > MIN_RECT) { remember(); imp.sel = imp.rects.push(d.rect) - 1; } }
  else if (d.del) { remember(); imp.rects.splice(d.i, 1); imp.sel = -1; }
  else if (!d.h) imp.sel = d.i === imp.sel ? -1 : d.i;
  renderRects();
}
impBox.addEventListener('pointerup', rectEnd);
impBox.addEventListener('pointercancel', rectEnd);
$('#impDel').onclick = () => { if (imp.sel >= 0) { imp.undo.push(imp.rects.slice()); imp.rects.splice(imp.sel, 1); imp.sel = -1; renderRects(); } };
$('#impUndo').onclick = () => { if (imp.undo.length) { imp.rects = imp.undo.pop(); imp.sel = -1; renderRects(); } };
$('#impMoreBtn').onclick = () => $('#impMore').classList.toggle('open');
$('#impMore').onclick = () => $('#impMore').classList.remove('open');
$('#impWhole').onclick = () => savePage([{ x: 0, y: 0, w: 1, h: 1 }]);
$('#impDone').onclick = () => (imp.rects.length ? savePage(imp.rects) : alert('단계마다 네모를 그리거나 "한 장 통째로"를 눌러 주세요.'));
// Each rectangle → one step image (JPEG, long side ≤ 1200px) in IndexedDB; only then is it added to build.photoSteps.
async function savePage(rects) {
  const v = imp.view, list = [];
  for (const r of rects) {
    const sx = Math.round(r.x * v.width), sy = Math.round(r.y * v.height);
    const sw = Math.max(1, Math.round(r.w * v.width)), sh = Math.max(1, Math.round(r.h * v.height)), s = Math.min(1, 1200 / Math.max(sw, sh));
    const c = canvasOf(Math.round(sw * s) || 1, Math.round(sh * s) || 1);
    c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) return warn('사진을 만들지 못했어요. 다시 해 주세요.');
    list.push([uid(), blob]);
  }
  try { await photoPut(list); } catch { return warn('사진을 저장하지 못했어요. 저장 공간이 부족할 수 있어요. (작품은 그대로예요)'); }
  if (!photoMode()) { // bricks made before the photos stay in front of photo 1 instead of being tied to the photos
    build.bricks = L.compactSteps(build.bricks);
    build.photoBase = L.stepCount(build.bricks);
    undoStack = []; redoStack = []; // older undo states don't know about the photos
  }
  (build.photoSteps ||= []).push(...list.map(([id]) => ({ id })));
  build.updated = Date.now();
  persist();
  nextFile();
}

// ---------- player ----------
const haloMat = new THREE.MeshBasicMaterial({ color: '#ffd23f', side: THREE.BackSide, transparent: true, depthWrite: false });
let P = null;
function openPlayer(fromKids) {
  show($('#plEdit'), !fromKids);
  $('#plHome').onclick = () => go(fromKids ? 'kids' : 'home');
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
    el.style.setProperty('--a', (sc.start / N * 100) + '%'); // start / length along the bar; CSS picks the axis
    el.style.setProperty('--b', ((sc.end - sc.start + 1) / N * 100) + '%');
    el.innerHTML = `<b>${i + 1}</b>`;
    marks.append(el);
  });
  show($('#plStart'), false);
  goStep(1);
  updatePlayer(0);
  resize(); // phone: frame again now that the parts row has its height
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
  const dist = Math.max(P.radius, 1.5) / Math.sin(fitFov() / 2) * 1.25;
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
  plBar.style.setProperty('--p', (P.p / P.N * 100) + '%');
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
$('#plInfo').onclick = $('.plnav .hint').onclick = () => $('#player').classList.toggle('hint-on');
// 단계 막대: step 1 at the bottom (phone: on the left, the bar lies under the model), the fill grows as the model is built. Drag scrubs, tap jumps.
const plBar = $('#plBar');
let barDrag = null;
const barPos = e => {
  const r = plBar.querySelector('.track').getBoundingClientRect(), f = isPhone ? (e.clientX - r.left) / r.width : (r.bottom - e.clientY) / r.height;
  return Math.min(1, Math.max(0, f)) * P.N;
};
plBar.addEventListener('pointerdown', e => {
  if (!P || P.card) return;
  plBar.setPointerCapture(e.pointerId);
  barDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false };
});
plBar.addEventListener('pointermove', e => {
  if (!barDrag || e.pointerId !== barDrag.id) return;
  if (Math.hypot(e.clientX - barDrag.x0, e.clientY - barDrag.y0) > 8) barDrag.moved = true;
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

// ---------- phone mode: panels hide in drawers so the 3D view gets the screen ----------
// Elements with data-ph="slotId" move into that slot on phones and back to their spot (a comment marker) otherwise.
const phoneMQ = matchMedia('(max-width: 600px), (max-height: 500px)');
let isPhone = false, drawer = null, sheet = 'part', partTab = 'brick'; // drawer: null | 'sheet' (palette) | 'more' | 'menu'
const phHome = new Map();
function applyPhone() {
  isPhone = phoneMQ.matches;
  document.body.classList.toggle('phone', isPhone);
  for (const el of document.querySelectorAll('[data-ph]')) {
    if (!phHome.has(el)) { const mark = document.createComment(el.dataset.ph); el.before(mark); phHome.set(el, mark); }
    if (isPhone) $('#' + el.dataset.ph).append(el); else phHome.get(el).after(el);
  }
  if (isPhone && (tab === 'group' || tab === 'link')) sheet = tab;
  $('#palette').dataset.st = sheet;
  openDrawer(null);
  resize();
}
function openDrawer(d, st) {
  drawer = isPhone ? d : null;
  if (drawer === 'sheet' && st) {
    sheet = st;
    if (st === 'group' || st === 'link') tab = st;
    else if (tab === 'group' || tab === 'link') tab = partTab;
    $('#palette').dataset.st = st;
    renderPalette();
  }
  $('#palette').classList.toggle('open', drawer === 'sheet');
  $('#moreSheet').classList.toggle('open', drawer === 'more');
  $('#menuDrawer').classList.toggle('open', drawer === 'menu');
  show($('#scrim'), !!drawer);
}
$('#scrim').onclick = () => openDrawer(null);
$('#sheetTabs').onclick = e => { const st = e.target.dataset.st; if (st) openDrawer('sheet', st); };
$('#dock').onclick = () => openDrawer('sheet', sheet);
$('#mAll').onclick = () => { openDrawer(null); selectAll(); };
$('#mPhoto').onclick = e => { if (e.target.dataset.m) { openDrawer(null); $('#phMenu').onclick(e); } };
// swipes: up on the dock opens the sheet; down (or right, for the landscape side sheet) on a grab handle closes it
let swipe = null; // the finger usually ends outside the handle, so the end is watched on window
$('#dock').addEventListener('pointerdown', e => { swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, open: true }; });
for (const g of document.querySelectorAll('.drawer .grab, #sheetTabs')) g.addEventListener('pointerdown', e => { swipe = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
addEventListener('pointerup', e => {
  if (swipe?.id !== e.pointerId) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  if (swipe.open ? dy < -30 : Math.max(dx, dy) > 40) openDrawer(swipe.open ? 'sheet' : null, sheet);
  swipe = null;
});
phoneMQ.addEventListener('change', applyPhone);

// ---------- loop ----------
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  // editor: put the view centre in the middle of the free area between the side panels
  const st = (mode === 'editor' || (mode === 'player' && isPhone)) && $(`#${mode} .stage`).getBoundingClientRect();
  if (st && st.width) camera.setViewOffset(innerWidth, innerHeight,
    innerWidth / 2 - (st.left + st.width / 2), innerHeight / 2 - (st.top + st.height / 2), innerWidth, innerHeight);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  if (mode === 'player' && P) frameCamera();
  if (mode === 'photoImp') fitImp();
}
addEventListener('resize', resize);
applyPhone(); // also calls resize()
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
  const r = $('#editor .stage').getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight, gap = 14;
  const st = { top: r.top, right: r.right, left: isPhone ? Math.max(r.left, $('#tools').getBoundingClientRect().right) : r.left }; // phone: right of the toolbar
  const bottom = Math.min(r.bottom, ...['#actBar', '#dpad'].map($).filter(x => x.offsetParent).map(x => x.getBoundingClientRect().top));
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
  if (base?.n === 0) { floorMat.uniforms.uC.value.copy(controls.target); floorMat.uniforms.uR.value = 12 + camera.position.distanceTo(controls.target) * 1.6; }
  if (mode === 'player' && P) updatePlayer(dt);
  placeGhostBtns();
  if (mode === 'editor' || mode === 'player') renderer.render(scene, camera);
});
go('kids');
