// Pure grid logic: no three.js, no DOM. x,z in studs, y in plates.

export const KIND_KO = { brick: '브릭', plate: '플레이트', tile: '타일', slope: '경사', box: '기타 부품' };

export const COLORS = [
  ['#F4F4F4', '하양'], ['#A0A5A9', '밝은 회색'], ['#6C6E68', '진한 회색'], ['#1B2A34', '검정'],
  ['#C91A09', '빨강'], ['#720E0F', '진한 빨강'], ['#FE8A18', '주황'], ['#F2CD37', '노랑'],
  ['#BBE90B', '연두'], ['#237841', '초록'], ['#184632', '진한 초록'], ['#9FC3E9', '하늘'],
  ['#0055BF', '파랑'], ['#0A3463', '남색'], ['#E4CD9E', '베이지'], ['#583927', '갈색'],
  ['#FC97AC', '분홍'], ['#81007B', '보라'],
].map(([hex, name]) => ({ hex, name }));

const SIZES = {
  brick: ['1x1', '1x2', '1x3', '1x4', '1x6', '1x8', '2x2', '2x3', '2x4', '2x6', '2x8'],
  plate: ['1x1', '1x2', '1x3', '1x4', '1x6', '1x8', '2x2', '2x3', '2x4', '2x6', '2x8', '4x4', '4x6', '6x6'],
  tile: ['1x1', '1x2', '1x4', '2x2'],
  slope: ['1x2', '2x2', '2x3', '2x4'],
};

export const BUILTIN_PARTS = Object.entries(SIZES).flatMap(([kind, list]) => list.map(s => {
  const [w, d] = s.split('x').map(Number);
  return { id: `${kind}-${s}`, kind, w, d, h: heightOf({ kind }), name: `${w}×${d} ${KIND_KO[kind]}` };
}));

export function heightOf(part) {
  return part.kind === 'brick' || part.kind === 'slope' ? 3 : part.kind === 'box' ? part.h : 1;
}

export function footprint(part, rot) {
  return rot ? { w: part.d, d: part.w } : { w: part.w, d: part.d };
}

const key = (x, y, z) => `${x},${y},${z}`;

function eachCell(b, part, fn) {
  const { w, d } = footprint(part, b.rot), h = heightOf(part);
  for (let x = b.x; x < b.x + w; x++) for (let z = b.z; z < b.z + d; z++) for (let y = b.y; y < b.y + h; y++) fn(x, y, z);
}

export function buildOccupancy(bricks, getPart) {
  const occ = new Map();
  bricks.forEach((b, i) => { const p = getPart(b.partId); if (p) eachCell(b, p, (x, y, z) => occ.set(key(x, y, z), i)); });
  return occ;
}

export function overlaps(occ, cand, part) {
  let hit = false;
  eachCell(cand, part, (x, y, z) => { if (occ.has(key(x, y, z))) hit = true; });
  return hit;
}

export function isSupported(occ, cand, part) {
  if (cand.y === 0) return true;
  const { w, d } = footprint(part, cand.rot), h = heightOf(part);
  for (let x = cand.x; x < cand.x + w; x++) for (let z = cand.z; z < cand.z + d; z++) {
    if (occ.has(key(x, cand.y - 1, z)) || occ.has(key(x, cand.y + h, z))) return true;
  }
  return false;
}

export function canPlace(bricks, cand, getPart, size) {
  const part = getPart(cand.partId);
  if (!part || cand.y < 0) return false;
  const { w, d } = footprint(part, cand.rot);
  if (cand.x < 0 || cand.z < 0 || cand.x + w > size || cand.z + d > size) return false;
  const occ = buildOccupancy(bricks, getPart);
  return !overlaps(occ, cand, part) && isSupported(occ, cand, part);
}

// hit: {onBase, point:{x,y,z} in studs/world, normal, brick:{x,y,z,w,d,h} (rotated footprint, plates)}
// plateH converts world y to plates. Returns {x,y,z} for a new part of footprint fw×fd and height h.
export function snapFromHit(hit, fw, fd, h, plateH) {
  const p = hit.point, cx = Math.round(p.x - fw / 2), cz = Math.round(p.z - fd / 2);
  if (hit.onBase) return { x: cx, y: 0, z: cz };
  const b = hit.brick, n = hit.normal, top = (b.y + b.h) * plateH, bot = b.y * plateH;
  if (p.y > top - 0.01 || n.y > 0.5) return { x: cx, y: b.y + b.h, z: cz };
  if (p.y < bot + 0.01 || n.y < -0.5) return { x: cx, y: b.y - h, z: cz };
  if (Math.abs(n.x) > Math.abs(n.z)) return { x: n.x > 0 ? b.x + b.w : b.x - fw, y: b.y, z: cz };
  return { x: cx, y: b.y, z: n.z > 0 ? b.z + b.d : b.z - fd };
}

// Renumber steps to 0..n-1 keeping order; removes gaps left by deletions.
export function compactSteps(bricks) {
  const map = new Map([...new Set(bricks.map(b => b.step))].sort((a, b) => a - b).map((s, i) => [s, i]));
  return bricks.map(b => ({ ...b, step: map.get(b.step) }));
}

export function stepCount(bricks) { return new Set(bricks.map(b => b.step)).size; }

export function groupParts(bricks) {
  const m = new Map();
  for (const b of bricks) {
    const k = b.partId + '|' + b.color;
    m.set(k, { partId: b.partId, color: b.color, count: (m.get(k)?.count || 0) + 1 });
  }
  return [...m.values()];
}

function hexRgb(hex) { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }

export function nearestColorName(hex, maxDist = 60) {
  const [r, g, b] = hexRgb(hex);
  let best = null, bd = Infinity;
  for (const c of COLORS) {
    const [R, G, B] = hexRgb(c.hex), d = Math.hypot(r - R, g - G, b - B);
    if (d < bd) { bd = d; best = c; }
  }
  return bd <= maxDist ? best.name : '내 색';
}

export function defaultName(colorName, kind, w, d) {
  return `${colorName} ${w}×${d} ${KIND_KO[kind]}`;
}

export const shifted = (b, dx, dy, dz) => ({ ...b, x: b.x + dx, y: b.y + dy, z: b.z + dz });
export const rotatedInPlace = b => ({ ...b, rot: b.rot ^ 1 }); // keeps the min corner

// Replace bricks[idxs] with `moved` (same order). All-or-nothing: each moved brick must fit and be
// supported in the final layout, ignoring its own old cells.
export function validMove(bricks, idxs, moved, getPart, size) {
  const drop = new Set(idxs);
  const final = bricks.filter((_, i) => !drop.has(i)).concat(moved);
  const base = final.length - moved.length;
  return moved.every((m, j) => canPlace(final.filter((_, k) => k !== base + j), m, getPart, size));
}

// Camera forward (fx,fz on the ground) → grid steps for screen "up" (away) and "right", snapped to an axis.
export function viewAxes(fx, fz) {
  const snap = (x, z) => Math.abs(x) >= Math.abs(z) ? [Math.sign(x), 0] : [0, Math.sign(z)];
  return { up: snap(fx, fz), right: snap(-fz, fx) };
}

const stepList = bricks => [...new Set(bricks.map(b => b.step))].sort((a, b) => a - b);

// Sections ("구간") as 0-based indices into the sorted step list: [{start, end}], end inclusive.
// A step starts a section if any of its bricks has sec; with no flag anywhere, a new section every 10 steps.
export function sections(bricks) {
  const steps = stepList(bricks), flagged = new Set(bricks.filter(b => b.sec).map(b => b.step));
  const starts = steps.map((_, i) => i).filter(i => i === 0 || (flagged.size ? flagged.has(steps[i]) : i % 10 === 0));
  return starts.map((s, j) => ({ start: s, end: (starts[j + 1] ?? steps.length) - 1 }));
}

// Same order and length, so selected indices stay valid. starts: Set of step values.
function withSectionStarts(bricks, starts) {
  return bricks.map(({ sec, ...b }) => (starts.has(b.step) ? { ...b, sec: true } : b));
}

// Flags every 10th step (the first step too, so the result is manual mode and can be adjusted).
export const autoSections = bricks => withSectionStarts(bricks, new Set(stepList(bricks).filter((_, i) => i % 10 === 0)));

// Toggles a section start at `step`, starting from the sections currently in effect (auto or manual).
export function toggleSectionAt(bricks, step) {
  const steps = stepList(bricks), starts = new Set(sections(bricks).map(s => steps[s.start]));
  if (step !== steps[0]) starts.has(step) ? starts.delete(step) : starts.add(step);
  return withSectionStarts(bricks, starts);
}
