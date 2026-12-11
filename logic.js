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

// rot = quarter turns 0..3 (old saves only have 0/1). Odd turns swap width and depth.
// A slope at rot 0 runs down toward +z; rot 1 → +x, rot 2 → -z, rot 3 → -x (three.js turns +y).
export function footprint(part, rot) {
  return rot & 1 ? { w: part.d, d: part.w } : { w: part.w, d: part.d };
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

export function isSupported(occ, cand, part, ground = 0) {
  if (cand.y === ground) return true;
  const { w, d } = footprint(part, cand.rot), h = heightOf(part);
  for (let x = cand.x; x < cand.x + w; x++) for (let z = cand.z; z < cand.z + d; z++) {
    if (occ.has(key(x, cand.y - 1, z)) || occ.has(key(x, cand.y + h, z))) return true;
  }
  return false;
}

// Ground in plates: the baseplate top (0), or with no baseplate (size 0) the lowest brick, so the floor follows the build down.
export function groundLevel(bricks, size) { return size || !bricks.length ? 0 : Math.min(...bricks.map(b => b.y)); }

// size 0 = no baseplate: no x/z bounds, y may go negative; the first brick may go anywhere.
export function canPlace(bricks, cand, getPart, size) {
  const part = getPart(cand.partId);
  if (!part) return false;
  const { w, d } = footprint(part, cand.rot);
  if (size && (cand.y < 0 || cand.x < 0 || cand.z < 0 || cand.x + w > size || cand.z + d > size)) return false;
  const occ = buildOccupancy(bricks, getPart);
  if (overlaps(occ, cand, part)) return false;
  return (!size && !bricks.length) || isSupported(occ, cand, part, groundLevel(bricks, size));
}

// Indices of bricks not connected (through stacking with overlapping studs) to a brick that rests on the ground.
export function floatingBricks(bricks, getPart, size) {
  const occ = buildOccupancy(bricks, getPart), ground = groundLevel(bricks, size), root = bricks.map((_, i) => i);
  const find = i => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  bricks.forEach((b, i) => {
    const p = getPart(b.partId);
    if (!p) return;
    const { w, d } = footprint(p, b.rot), top = b.y + heightOf(p);
    for (let x = b.x; x < b.x + w; x++) for (let z = b.z; z < b.z + d; z++) {
      const j = occ.get(key(x, top, z));
      if (j !== undefined) root[find(j)] = find(i);
    }
  });
  const grounded = new Set(bricks.flatMap((b, i) => (b.y === ground || !getPart(b.partId) ? [find(i)] : [])));
  return bricks.map((_, i) => i).filter(i => !grounded.has(find(i)));
}

// hit: {onBase, point:{x,y,z} in studs/world, normal, brick:{x,y,z,w,d,h} (rotated footprint, plates)}
// plateH converts world y to plates. Returns {x,y,z} for a new part of footprint fw×fd and height h.
export function snapFromHit(hit, fw, fd, h, plateH) {
  const p = hit.point, cx = Math.round(p.x - fw / 2), cz = Math.round(p.z - fd / 2);
  if (hit.onBase) return { x: cx, y: hit.ground || 0, z: cz };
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
export const rotatedInPlace = b => ({ ...b, rot: (b.rot + 1) % 4 }); // keeps the min corner

// Quarter turn (same direction as rot + 1) of several bricks together around the centre of their footprint box.
export function rotatedGroup(list, getPart) {
  if (list.length === 1) return [rotatedInPlace(list[0])];
  const fps = list.map(b => footprint(getPart(b.partId), b.rot));
  const x0 = Math.min(...list.map(b => b.x)), x1 = Math.max(...list.map((b, i) => b.x + fps[i].w));
  const z0 = Math.min(...list.map(b => b.z)), z1 = Math.max(...list.map((b, i) => b.z + fps[i].d));
  const W = x1 - x0, D = z1 - z0, ox = Math.floor((W - D) / 2), oz = Math.floor((D - W) / 2);
  return list.map((b, i) => ({ ...b, rot: (b.rot + 1) % 4, x: x0 + b.z - z0 + ox, z: z0 + x1 - b.x - fps[i].w + oz }));
}

// Mirror copies of `list` across the plane at the side `sign` (+1 max edge, -1 min edge) of their box on `axis` ('x' | 'z'),
// so the copy touches the original. All parts are mirror-symmetric, so a mirror = same part, reflected corner, adjusted rot:
// facing along the mirror axis flips (rot + 2), facing across it stays.
// shortcut: handed parts (left/right-only pieces) don't exist yet; when added they need a mirror-partner mapping and a warning.
export function mirrored(list, getPart, axis, sign) {
  const fps = list.map(b => footprint(getPart(b.partId), b.rot)), len = axis === 'x' ? 'w' : 'd';
  const lo = Math.min(...list.map(b => b[axis])), hi = Math.max(...list.map((b, i) => b[axis] + fps[i][len]));
  const plane = sign > 0 ? hi : lo, flip = axis === 'x' ? 1 : 0; // rot parity whose slope faces along this axis
  return list.map((b, i) => ({ ...b, [axis]: 2 * plane - b[axis] - fps[i][len], rot: (b.rot & 1) === flip ? (b.rot + 2) % 4 : b.rot }));
}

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

// ---------- groups: build.groups = [{id, name, parent}], brick.g = innermost group id ----------
// Group ids stay stable (copied only on duplicate) so a later "component" feature can point at them.

export function groupPath(groups, gid) { // [outermost, …, innermost]; cycle-safe for imported data
  const byId = new Map(groups.map(g => [g.id, g])), out = [];
  for (let g = byId.get(gid); g && !out.includes(g.id); g = byId.get(g.parent)) out.unshift(g.id);
  return out;
}

export const groupMembers = (bricks, groups, gid) => bricks.map((_, i) => i).filter(i => groupPath(groups, bricks[i].g).includes(gid));

// Selection levels for a tap on brick i: outermost group's bricks, …, innermost group's bricks, the brick alone.
export function selectLevels(bricks, groups, i) {
  const levels = [...groupPath(groups, bricks[i].g).map(id => groupMembers(bricks, groups, id)), [i]];
  return levels.filter((l, k) => k === 0 || l.length < levels[k - 1].length);
}

// The selection as tree nodes: per brick, its outermost group whose bricks are all selected, else the brick itself.
export function topNodes(bricks, groups, idxs) {
  const sel = new Set(idxs), whole = new Map(), nodes = new Map();
  const isWhole = id => {
    if (!whole.has(id)) whole.set(id, groupMembers(bricks, groups, id).every(j => sel.has(j)));
    return whole.get(id);
  };
  for (const i of idxs) {
    const id = groupPath(groups, bricks[i].g).find(isWhole);
    nodes.set(id ? 'g' + id : 'b' + i, id ? { group: id } : { brick: i });
  }
  return [...nodes.values()];
}

const withG = (b, g) => { const { g: _, ...r } = b; return g ? { ...r, g } : r; };

// One rule: the selection's top nodes (whole groups stay whole, loose bricks move alone) go into the new group,
// which sits under the deepest group containing all of them. Usually they share a parent, so nothing else changes.
export function makeGroup(bricks, groups, idxs, id, name) {
  const nodes = topNodes(bricks, groups, idxs), byId = new Map(groups.map(g => [g.id, g]));
  const chains = nodes.map(n => groupPath(groups, n.group ? byId.get(n.group).parent : bricks[n.brick].g));
  const lca = chains.reduce((a, c) => a.filter((x, k) => c[k] === x));
  const gs = new Set(nodes.map(n => n.group)), bs = new Set(nodes.map(n => n.brick));
  return {
    bricks: bricks.map((b, i) => (bs.has(i) ? withG(b, id) : b)),
    groups: groups.map(g => (gs.has(g.id) ? { ...g, parent: id } : g)).concat({ id, name, parent: lca.at(-1) ?? null }),
  };
}

// Children (groups and bricks) move up to the removed group's parent.
export function ungroup(bricks, groups, id) {
  const p = groups.find(g => g.id === id)?.parent ?? null;
  return {
    bricks: bricks.map(b => (b.g === id ? withG(b, p) : b)),
    groups: groups.filter(g => g.id !== id).map(g => (g.parent === id ? { ...g, parent: p } : g)),
  };
}

// Copies of bricks[idxs] (same order); whole selected groups are recreated with fresh ids under the same parent.
export function duplicateNodes(bricks, groups, idxs, newId, suffix = '') {
  const byId = new Map(groups.map(g => [g.id, g])), map = new Map(), added = [];
  const clone = (id, parent, top) => {
    const nid = newId(), g = byId.get(id);
    map.set(id, nid);
    added.push({ ...g, id: nid, parent, name: top ? g.name + suffix : g.name });
    groups.filter(c => c.parent === id).forEach(c => clone(c.id, nid));
  };
  for (const n of topNodes(bricks, groups, idxs)) if (n.group) clone(n.group, byId.get(n.group).parent ?? null, true);
  return { copies: idxs.map(i => (map.has(bricks[i].g) ? { ...bricks[i], g: map.get(bricks[i].g) } : { ...bricks[i] })), groups: added };
}

// Drops groups/links with no bricks and brick refs to missing ones. Keeps brick order and length.
export function pruneRefs(bricks, groups, links) {
  const gids = new Set(groups.map(g => g.id)), lids = new Set(links.map(l => l.id));
  bricks = bricks.map(b => {
    let o = b.g !== undefined && !gids.has(b.g) ? withG(b, null) : b;
    if (o.link !== undefined && !lids.has(o.link)) { const { link, ...r } = o; o = r; }
    return o;
  });
  const used = new Set(bricks.flatMap(b => groupPath(groups, b.g))), usedL = new Set(bricks.map(b => b.link));
  return {
    bricks,
    groups: groups.filter(g => used.has(g.id)).map(g => (g.parent != null && !used.has(g.parent) ? { ...g, parent: null } : g)),
    links: links.filter(l => usedL.has(l.id)),
  };
}

// ---------- property links: build.links = [{id, name, color, shape}], brick.link = id ----------

// idxs plus every brick sharing a link with one of them whose `prop` ('color' | 'shape') is on.
export function linkExpand(bricks, links, idxs, prop) {
  const on = new Set(links.filter(l => l[prop]).map(l => l.id)), sel = new Set(idxs);
  const hit = new Set(idxs.map(i => bricks[i].link).filter(id => on.has(id)));
  return bricks.map((_, i) => i).filter(i => sel.has(i) || hit.has(bricks[i].link));
}

// Swap partId in place (same corner and rot). A brick whose new shape would overlap another (or leave the baseplate) is skipped.
export function swapParts(bricks, idxs, partId, getPart, size) {
  const out = bricks.slice(), part = getPart(partId);
  let skipped = 0;
  for (const i of idxs) {
    if (out[i].partId === partId) continue;
    const cand = { ...out[i], partId }, { w, d } = footprint(part, cand.rot);
    const occ = buildOccupancy(out.filter((_, k) => k !== i), getPart);
    if (overlaps(occ, cand, part) || (size && (cand.x + w > size || cand.z + d > size))) skipped++;
    else out[i] = cand;
  }
  return { bricks: out, skipped };
}

export function nextName(list, prefix) {
  let n = 1;
  while (list.some(x => x.name === `${prefix} ${n}`)) n++;
  return `${prefix} ${n}`;
}

// ---------- assembly order ----------

// Renumbers steps so the model grows from the bottom: each step stays whole; next comes the step whose bricks can all be
// built now (on the ground, or touching an already built brick above or below, incl. one of the same step), lowest first,
// ties by old order. If nothing is buildable (floating leftovers), the lowest remaining step goes next.
export function reorderBottomUp(bricks, getPart, size) {
  const ground = groundLevel(bricks, size), occ = new Set(), left = stepList(bricks);
  const members = s => bricks.map((_, i) => i).filter(i => bricks[i].step === s);
  const cells = (b, fn) => { const p = getPart(b.partId); if (p) eachCell(b, p, (x, y, z) => fn(key(x, y, z))); };
  const touches = (b, set) => {
    const p = getPart(b.partId);
    if (!p || b.y === ground) return true;
    const { w, d } = footprint(p, b.rot), h = heightOf(p);
    for (let x = b.x; x < b.x + w; x++) for (let z = b.z; z < b.z + d; z++) if (set.has(key(x, b.y - 1, z)) || set.has(key(x, b.y + h, z))) return true;
    return false;
  };
  const buildable = s => { // grow inside the step from what's already built
    const todo = members(s), set = new Set(occ);
    for (let grew = true; grew && todo.length;) {
      grew = false;
      for (let k = todo.length - 1; k >= 0; k--) if (touches(bricks[todo[k]], set)) { cells(bricks[todo[k]], c => set.add(c)); todo.splice(k, 1); grew = true; }
    }
    return !todo.length;
  };
  const minY = s => Math.min(...members(s).map(i => bricks[i].y)), order = new Map();
  while (left.length) {
    const ok = left.filter(buildable), pool = ok.length ? ok : left;
    const s = pool.reduce((a, c) => (minY(c) < minY(a) ? c : a));
    left.splice(left.indexOf(s), 1);
    order.set(s, order.size);
    members(s).forEach(i => cells(bricks[i], c => occ.add(c)));
  }
  return bricks.map(b => ({ ...b, step: order.get(b.step) }));
}

// Selected bricks (keeping their order among themselves) jump past one neighbouring step: dir -1 earlier, +1 later.
// If their first (last) step also holds unselected bricks, the neighbour is that rest, so they are split out first.
// Returns null when there is nothing to pass. Steps come back fractional: run compactSteps after.
export function moveSteps(bricks, idxs, dir) {
  const sel = new Set(idxs), ss = idxs.map(i => bricks[i].step), first = Math.min(...ss), last = Math.max(...ss);
  const rest = bricks.filter((_, i) => !sel.has(i)).map(b => b.step);
  const n = dir < 0 ? Math.max(...rest.filter(s => s <= first)) : Math.min(...rest.filter(s => s >= last));
  if (!Number.isFinite(n)) return null;
  const span = last - first + 1;
  return bricks.map((b, i) => (sel.has(i) ? { ...b, step: n + (dir < 0 ? -0.9 : 0.1) + 0.8 * (b.step - first) / span } : b));
}

// Selected bricks join the step just before their first step (null if there is none).
export function mergePrev(bricks, idxs) {
  const first = Math.min(...idxs.map(i => bricks[i].step)), prev = Math.max(...bricks.map(b => b.step).filter(s => s < first));
  if (!Number.isFinite(prev)) return null;
  const sel = new Set(idxs);
  return bricks.map((b, i) => (sel.has(i) ? { ...b, step: prev } : b));
}

// Every step touched by the selection becomes one step per brick, in placement (array) order.
export function splitSteps(bricks, idxs) {
  const touched = new Set(idxs.map(i => bricks[i].step)), seen = new Map();
  return bricks.map(b => {
    if (!touched.has(b.step)) return b;
    const k = seen.get(b.step) || 0;
    seen.set(b.step, k + 1);
    return { ...b, step: b.step + k / (bricks.length + 1) };
  });
}
