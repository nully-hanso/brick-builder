import assert from 'node:assert/strict';
import { BUILTIN_PARTS, footprint, buildOccupancy, overlaps, isSupported, canPlace, compactSteps, stepCount,
  defaultName, nearestColorName, snapFromHit, nextFit, groupParts,
  shifted, rotatedInPlace, validMove, viewAxes, sections, autoSections, toggleSectionAt,
  groundLevel, floatingBricks, rotatedGroup, groupPath, groupMembers, selectLevels, makeGroup, ungroup, duplicateNodes,
  pruneRefs, linkExpand, swapParts, nextName, mirrored, reorderBottomUp, moveSteps, mergePrev, splitSteps,
  homography, applyHomography, swapSteps, dropStep, shiftSteps, toBase, resizeRect } from './logic.js';

const parts = Object.fromEntries(BUILTIN_PARTS.map(p => [p.id, p]));
const get = id => parts[id];
const b = (partId, x, y, z, rot = 0, step = 0) => ({ partId, color: '#C91A09', x, y, z, rot, step });

// rotated footprint
assert.deepEqual(footprint(get('brick-2x4'), 0), { w: 2, d: 4 });
assert.deepEqual(footprint(get('brick-2x4'), 1), { w: 4, d: 2 });

// overlap
const base = [b('brick-2x4', 0, 0, 0)];
const occ = buildOccupancy(base, get);
assert.equal(occ.size, 2 * 4 * 3);
assert.ok(overlaps(occ, b('plate-1x1', 1, 2, 3), get('plate-1x1')));
assert.ok(!overlaps(occ, b('plate-1x1', 2, 0, 0), get('plate-1x1')));
assert.ok(overlaps(occ, b('brick-2x4', 1, 0, 3, 1), get('brick-2x4')), 'rotated brick overlaps corner');

// support rule
assert.ok(canPlace([], b('brick-2x2', 0, 0, 0), get, 16), 'on baseplate ok');
assert.ok(!canPlace([], b('brick-2x2', 0, 3, 0), get, 16), 'floating rejected');
assert.ok(canPlace(base, b('brick-2x2', 1, 3, 3), get, 16), 'stacked with partial overlap ok');
assert.ok(!canPlace(base, b('brick-2x2', 2, 3, 0), get, 16), 'next to top but not on it rejected');
assert.ok(isSupported(buildOccupancy([b('brick-2x2', 0, 4, 0)], get), b('plate-1x1', 0, 3, 0), get('plate-1x1')), 'hanging under ok');
assert.ok(!canPlace(base, b('brick-2x4', 0, 0, 0), get, 16), 'overlap rejected');
assert.ok(!canPlace([], b('brick-2x4', 15, 0, 0), get, 16), 'out of baseplate rejected');

// step compaction after deletion
const steps = [b('brick-1x1', 0, 0, 0, 0, 0), b('brick-1x1', 1, 0, 0, 0, 3), b('brick-1x1', 2, 0, 0, 0, 3), b('brick-1x1', 3, 0, 0, 0, 7)];
assert.deepEqual(compactSteps(steps).map(x => x.step), [0, 1, 1, 2]);
assert.equal(stepCount(steps), 3);
assert.deepEqual(groupParts(steps), [{ partId: 'brick-1x1', color: '#C91A09', count: 4 }]);

// round parts: brick/plate heights, stack like square ones, name and mirror work; every built-in kind has a Korean name
assert.equal(get('rbrick-2x2').h, 3);
assert.equal(get('rplate-1x1').h, 1);
assert.ok(canPlace([b('rbrick-2x2', 0, 0, 0)], b('rplate-1x1', 1, 3, 1), get, 16), 'round plate on round brick ok');
assert.ok(!canPlace([b('rbrick-2x2', 0, 0, 0)], b('rplate-1x1', 1, 2, 1), get, 16), 'inside a round brick rejected');
for (const s of ['1x1', '2x2']) {
  const r = get(`rtile-${s}`), t = get(`tile-${s}`);
  assert.deepEqual([r.w, r.d, r.h], [t.w, t.d, t.h], 'round tile takes the same cells as the square one');
  for (const y of [0, 1, 2]) assert.equal(canPlace([b(r.id, 0, 0, 0)], b('brick-1x1', 0, y, 0), get, 16),
    canPlace([b(t.id, 0, 0, 0)], b('brick-1x1', 0, y, 0), get, 16), 'same stacking rule as the square tile');
}
assert.equal(defaultName('하양', 'rtile', 1, 1), '하양 1×1 둥근 타일');
assert.equal(defaultName('빨강', 'rbrick', 2, 2), '빨강 2×2 원기둥 브릭');
assert.deepEqual(mirrored([b('rbrick-2x2', 0, 0, 0)], get, 'x', 1).map(m => [m.x, m.z]), [[2, 0]]);
assert.ok(BUILTIN_PARTS.every(p => !p.name.includes('undefined')));

// naming
assert.equal(defaultName('빨강', 'brick', 2, 4), '빨강 2×4 브릭');
assert.equal(defaultName('파랑', 'box', 1, 2), '파랑 1×2 기타 부품');
assert.equal(get('plate-4x6').name, '4×6 플레이트');
assert.equal(nearestColorName('#C81B0A'), '빨강');
assert.equal(nearestColorName('#00FFFF'), '내 색');

// snapping
const PH = 0.4;
assert.deepEqual(snapFromHit({ onBase: true, point: { x: 3.7, y: 0, z: 5.2 } }, 2, 4, 3, PH), { x: 3, y: 0, z: 3 });
const hb = { x: 0, y: 0, z: 0, w: 2, d: 4, h: 3 };
assert.deepEqual(snapFromHit({ point: { x: 1.2, y: 1.2, z: 2.1 }, normal: { x: 0, y: 1, z: 0 }, brick: hb }, 1, 1, 1, PH), { x: 1, y: 3, z: 2 });
assert.deepEqual(snapFromHit({ point: { x: 2, y: 0.6, z: 1.5 }, normal: { x: 1, y: 0, z: 0 }, brick: hb }, 1, 2, 3, PH), { x: 2, y: 0, z: 1 });
assert.deepEqual(snapFromHit({ point: { x: 0.5, y: 0.6, z: 0 }, normal: { x: 0, y: 0, z: -1 }, brick: hb }, 1, 2, 3, PH), { x: 0, y: 0, z: -2 });

// a bigger part touched onto the side of a smaller one goes on top; same size or smaller goes beside
const sb = { x: 5, y: 0, z: 5, w: 1, d: 1, h: 3 }, side = { point: { x: 5.5, y: 0.6, z: 6 }, normal: { x: 0, y: 0, z: 1 }, brick: sb };
assert.equal(snapFromHit(side, 4, 4, 1, PH).y, 3);
assert.deepEqual(snapFromHit(side, 1, 1, 1, PH), { x: 5, y: 0, z: 6 });
{ // nextFit: climbs over what is in the way, skips heights with nothing underneath, null when nothing holds it
  const post = b('rbrick-1x1', 5, 0, 5), over = b('plate-4x4', 4, 0, 4), away = b('plate-4x4', 9, 0, 9);
  assert.equal(nextFit([post], [], [over], 1, get, 0), 3);
  assert.equal(nextFit([post, { ...over, y: 3 }], [1], [{ ...over, y: 3 }], -1, get, 16), null, 'post fills the space below');
  assert.equal(nextFit([post, away], [1], [away], 1, get, 16), null, 'no brick to rest on');
  const roof = b('plate-2x2', 5, 3, 5), floor = b('plate-1x1', 6, 0, 6);
  assert.equal(nextFit([post, roof, floor], [2], [floor], 1, get, 16), 2, 'hangs right under the roof plate');
}

// moves and nudges
const A = b('brick-2x2', 0, 0, 0), B = b('brick-2x2', 2, 0, 0);
assert.ok(!validMove([A, B], [0], [shifted(A, 1, 0, 0)], get, 16), 'nudge into collision refused');
assert.ok(validMove([A, B], [0], [shifted(A, 0, 0, 1)], get, 16), 'move overlapping own old cells allowed');
assert.ok(!validMove([A, B], [0], [shifted(A, 0, 3, 0)], get, 16), 'move into the air refused');
assert.ok(validMove([A, B], [0, 1], [shifted(A, 1, 0, 0), shifted(B, 1, 0, 0)], get, 16), 'multi-move together ok');
assert.ok(!validMove([A, B], [0, 1], [shifted(A, 13, 0, 0), shifted(B, 13, 0, 0)], get, 16), 'multi-move all-or-nothing');
const top = b('brick-2x2', 0, 3, 0);
assert.ok(validMove([A, top], [0, 1], [shifted(A, 0, 0, 5), shifted(top, 0, 0, 5)], get, 16), 'stack moves together');
const long = b('brick-2x4', 0, 0, 0), C = b('brick-1x1', 2, 0, 0);
assert.ok(validMove([long], [0], [rotatedInPlace(long)], get, 16), 'rotate in place ok');
assert.ok(!validMove([long, C], [0], [rotatedInPlace(long)], get, 16), 'rotate into neighbour refused');
assert.deepEqual(viewAxes(0, -1), { up: [0, -1], right: [1, 0] });
assert.deepEqual(viewAxes(0.9, 0.2), { up: [1, 0], right: [0, 1] });

// sections
const run = n => Array.from({ length: n }, (_, i) => b('brick-1x1', i % 16, 0, 0, 0, i));
assert.deepEqual(sections([]), []);
assert.deepEqual(sections(run(8)), [{ start: 0, end: 7 }]);
assert.deepEqual(sections(run(23)), [{ start: 0, end: 9 }, { start: 10, end: 19 }, { start: 20, end: 22 }], 'auto: every 10 steps');
const flagged = run(12).map(x => (x.step === 4 ? { ...x, sec: true } : x));
assert.deepEqual(sections(flagged), [{ start: 0, end: 3 }, { start: 4, end: 11 }], 'manual flag turns auto off');
assert.deepEqual(sections(compactSteps(flagged.filter(x => x.step !== 2))), [{ start: 0, end: 2 }, { start: 3, end: 10 }], 'flag survives deleting another step');
const auto = autoSections(flagged);
assert.deepEqual(sections(auto), [{ start: 0, end: 9 }, { start: 10, end: 11 }], 'auto re-applies, clearing manual flags');
assert.equal(auto.filter(x => x.sec).length, 2);
const t = toggleSectionAt(run(23), 5);
assert.deepEqual(sections(t).map(s => s.start), [0, 5, 10, 20], 'toggle keeps current auto sections');
assert.deepEqual(sections(toggleSectionAt(t, 10)).map(s => s.start), [0, 5, 20], 'toggle off');
assert.deepEqual(sections(toggleSectionAt(run(5), 0)), [{ start: 0, end: 4 }], 'first step always starts section 1');
assert.equal(toggleSectionAt(t, 10).length, 23);

// no baseplate (size 0)
assert.ok(canPlace([], b('brick-2x2', -40, 7, 99), get, 0), 'first brick anywhere');
assert.ok(canPlace(base, b('brick-2x2', 50, 0, -30), get, 0), 'far away on the floor ok');
assert.ok(!canPlace(base, b('brick-2x2', 50, 3, -30), get, 0), 'in the air rejected');
assert.ok(canPlace(base, b('plate-1x1', 0, -1, 0), get, 0), 'under the bottom brick ok (negative y)');
assert.ok(!canPlace(base, b('plate-1x1', 0, -1, 0), get, 16), 'negative y rejected on a baseplate');
assert.equal(groundLevel([b('brick-1x1', 0, 0, 0), b('plate-1x1', 0, -1, 0)], 0), -1);
assert.equal(groundLevel([b('brick-1x1', 0, 5, 0)], 16), 0);
assert.ok(canPlace([b('brick-1x1', 0, 0, 0), b('plate-1x1', 0, -1, 0)], b('brick-1x1', 9, -1, 9), get, 0), 'floor follows the ground down');
assert.ok(validMove(base, [0], [shifted(base[0], 30, 0, 30)], get, 0), 'lone brick moves anywhere');

// floating
const hang = [b('brick-2x2', 0, 0, 0), b('plate-1x1', 2, 2, 0), b('brick-2x2', 1, 3, 0), b('plate-1x1', 2, 2, 1)];
assert.deepEqual(floatingBricks(hang, get, 16), [], 'hanging under a grounded brick is fine');
assert.deepEqual(floatingBricks([b('brick-1x1', 0, 0, 0), b('brick-1x1', 5, 0, 5)], get, 0), [], 'separate component on the floor ok');
const tower = [b('brick-2x2', 0, 0, 0), b('brick-2x2', 0, 3, 0), b('brick-2x2', 0, 6, 0), b('brick-1x1', 4, 0, 4)];
assert.deepEqual(floatingBricks(tower.filter((_, i) => i !== 1), get, 16), [1], 'brick left in the air after support deleted');
assert.deepEqual(floatingBricks([b('brick-2x2', 0, 3, 0), b('brick-2x2', 3, 0, 0)], get, 0), [0], 'no baseplate: ground = lowest brick');
assert.deepEqual(floatingBricks([b('brick-2x2', 0, 0, 0), b('brick-2x2', 2, 0, 0)], get, 0), [], 'side by side both on ground');

// group rotation
const rg = rotatedGroup([b('brick-2x4', 0, 0, 0), b('brick-1x1', 0, 0, 4)], get);
assert.deepEqual(rg.map(x => [x.x, x.z, x.rot]), [[-2, 1, 1], [2, 2, 1]]);
assert.ok(!overlaps(buildOccupancy([rg[0]], get), rg[1], get('brick-1x1')), 'rotated group stays apart');
assert.deepEqual(rotatedGroup([long], get), [rotatedInPlace(long)], 'single brick rotates in place');

// groups: house > wall > window ; brick 3 loose
const G = [{ id: 'house', name: '집', parent: null }, { id: 'wall', name: '벽', parent: 'house' }, { id: 'win', name: '창문', parent: 'wall' }];
const gb = [{ ...b('brick-1x1', 0, 0, 0), g: 'house' }, { ...b('brick-1x1', 1, 0, 0), g: 'wall' }, { ...b('brick-1x1', 2, 0, 0), g: 'win' }, b('brick-1x1', 3, 0, 0)];
assert.deepEqual(groupPath(G, 'win'), ['house', 'wall', 'win']);
assert.deepEqual(groupPath([{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }], 'a').length, 2, 'cycle-safe');
assert.deepEqual(groupMembers(gb, G, 'wall'), [1, 2]);
assert.deepEqual(selectLevels(gb, G, 2), [[0, 1, 2], [1, 2], [2]], 'tap levels outermost → brick');
assert.deepEqual(selectLevels(gb, G, 3), [[3]]);
assert.deepEqual(selectLevels(gb, G, 0), [[0, 1, 2], [0]]);
let r = makeGroup(gb, G, [1, 2, 3], 'n', '그룹 1'); // whole wall + loose brick → under the house? LCA of (house) and () = none
assert.equal(r.groups.find(g => g.id === 'n').parent, null);
assert.equal(r.groups.find(g => g.id === 'wall').parent, 'n', 'whole group moved as a unit');
assert.equal(r.bricks[3].g, 'n');
assert.equal(r.bricks[2].g, 'win', 'inner structure kept');
r = makeGroup(gb, G, [0, 1], 'n', '그룹 1'); // brick in house + part of wall (window not selected) → bricks move alone
assert.equal(r.groups.find(g => g.id === 'n').parent, 'house');
assert.equal(r.bricks[1].g, 'n');
assert.equal(r.bricks[0].g, 'n');
r = makeGroup(gb, G, [0, 1, 2], 'n', '그룹 1'); // the whole house → wrapped
assert.equal(r.groups.find(g => g.id === 'house').parent, 'n');
assert.equal(r.groups.find(g => g.id === 'n').parent, null);
r = ungroup(gb, G, 'wall');
assert.equal(r.bricks[1].g, 'house');
assert.equal(r.groups.find(g => g.id === 'win').parent, 'house');
assert.equal(ungroup(gb, G, 'house').bricks[0].g, undefined);
let ids = 0;
const dn = duplicateNodes(gb, G, [1, 2], () => 'c' + ids++);
assert.deepEqual(dn.groups.map(g => [g.id, g.parent]), [['c0', 'house'], ['c1', 'c0']], 'group subtree recreated');
assert.deepEqual(dn.copies.map(x => x.g), ['c0', 'c1']);
assert.equal(duplicateNodes(gb, G, [2], () => 'z').copies[0].g, 'z', 'whole innermost group duplicated');
assert.equal(duplicateNodes(gb, G, [0], () => 'z').copies[0].g, 'house', 'part of a group stays in it');
const pr = pruneRefs(gb.filter((_, i) => i !== 2), G, [{ id: 'L1' }, { id: 'L2' }]);
assert.deepEqual(pr.groups.map(g => g.id), ['house', 'wall'], 'empty window group pruned');
assert.deepEqual(pruneRefs([{ ...b('brick-1x1', 0, 0, 0), g: 'gone', link: 'L1' }], G, [{ id: 'L1' }]).bricks[0].g, undefined);
assert.deepEqual(pr.links, []);

// links
const lb = [{ ...b('brick-1x1', 0, 0, 0), link: 'L' }, b('brick-1x1', 1, 0, 0), { ...b('brick-1x1', 5, 0, 0), link: 'L' }];
assert.deepEqual(linkExpand(lb, [{ id: 'L', color: true, shape: false }], [0], 'color'), [0, 2]);
assert.deepEqual(linkExpand(lb, [{ id: 'L', color: true, shape: false }], [0], 'shape'), [0]);
const sw = swapParts([b('brick-1x1', 0, 0, 0), b('brick-1x1', 1, 0, 0), b('brick-1x1', 5, 0, 0)], [0, 2], 'brick-2x2', get, 0);
assert.equal(sw.skipped, 1, 'no room next to the neighbour');
assert.deepEqual(sw.bricks.map(x => x.partId), ['brick-1x1', 'brick-1x1', 'brick-2x2']);
assert.equal(swapParts([b('brick-1x1', 15, 0, 0)], [0], 'brick-2x2', get, 16).skipped, 1, 'off the baseplate');
// rotation now has 4 quarter turns; old 0/1 still valid
assert.deepEqual(footprint(get('brick-2x4'), 3), { w: 4, d: 2 });
assert.equal(rotatedInPlace(rotatedInPlace(b('slope-2x2', 0, 0, 0, 1))).rot, 3);

// mirror: slope rot 0 runs down toward +z, rot 1 toward +x
const ms = [b('slope-2x3', 0, 0, 0, 0), b('slope-2x3', 2, 0, 0, 1)]; // 2x3 at x0..2,z0..3 ; rot1 is 3x2 at x2..5,z0..2
let mm = mirrored(ms, get, 'x', 1);
assert.deepEqual(mm.map(x => [x.x, x.z, x.rot]), [[8, 0, 0], [5, 0, 3]], 'left/right: x reflected at the right edge; +x slope now faces -x');
mm = mirrored(ms, get, 'z', -1);
assert.deepEqual(mm.map(x => [x.x, x.z, x.rot]), [[0, -3, 2], [2, -2, 1]], 'front/back: z reflected at the min edge; +z slope now faces -z');
assert.ok(!mm.some((m, j) => overlaps(buildOccupancy([...ms, ...mm.filter((_, k) => k !== j)], get), m, get(m.partId))), 'mirror copy touches, no overlap');
assert.deepEqual(mirrored(mirrored(ms, get, 'x', 1), get, 'x', -1).map(x => [x.x, x.rot]), ms.map(x => [x.x, x.rot]), 'mirroring back restores');
assert.equal(duplicateNodes(gb, G, [1, 2], () => 'q', ' (거울)').groups[0].name, '벽 (거울)');
assert.equal(nextName([{ name: '그룹 1' }], '그룹'), '그룹 2');

// assembly order
const st = (bs) => compactSteps(bs).map(x => x.step);
const late = [b('brick-2x2', 0, 3, 0, 0, 0), b('brick-2x2', 0, 6, 0, 0, 1), b('brick-2x2', 0, 0, 0, 0, 2), b('brick-1x1', 5, 0, 5, 0, 1)];
assert.deepEqual(reorderBottomUp(late, get, 16).map(x => x.step), [1, 2, 0, 2], 'bottom brick added last moves to the front; step 1 stays whole');
const hangs = [b('brick-2x2', 0, 0, 0, 0, 0), b('plate-1x1', 2, 2, 2, 0, 1), b('brick-2x2', 1, 3, 1, 0, 2)];
assert.deepEqual(reorderBottomUp(hangs, get, 0).map(x => x.step), [0, 2, 1], 'hanging plate waits for the brick above it');
assert.deepEqual(reorderBottomUp([b('brick-1x1', 0, 9, 0, 0, 0), b('brick-1x1', 3, 0, 0, 0, 1)], get, 16).map(x => x.step), [1, 0], 'floating leftover goes last');
const flg = [{ ...b('brick-1x1', 0, 3, 0, 0, 0) }, { ...b('brick-1x1', 0, 0, 0, 0, 1), sec: true }];
assert.equal(reorderBottomUp(flg, get, 16)[1].sec, true, 'section flag travels with its brick');
const five = [0, 1, 2, 3, 4].map(i => b('brick-1x1', i, 0, 0, 0, i));
assert.deepEqual(st(moveSteps(five, [2], -1)), [0, 2, 1, 3, 4], 'one step earlier = swap');
assert.deepEqual(st(moveSteps(five, [2], 1)), [0, 1, 3, 2, 4], 'one step later = swap');
assert.equal(moveSteps(five, [0], -1), null, 'first step cannot go earlier');
const pair = [b('brick-1x1', 0, 0, 0, 0, 0), b('brick-1x1', 1, 0, 0, 0, 1), b('brick-1x1', 2, 0, 0, 0, 1)];
assert.deepEqual(st(moveSteps(pair, [2], -1)), [0, 2, 1], 'part of a step: split out before the rest');
assert.deepEqual(st(moveSteps(pair, [1], 1)), [0, 2, 1], 'part of a step: split out after the rest');
assert.deepEqual(st(moveSteps(five, [1, 3], 1)), [0, 3, 1, 4, 2], 'scattered selection gathers after the next unselected step, order kept');
assert.deepEqual(st(moveSteps(five, [1, 2], 1)), [0, 2, 3, 1, 4], 'two whole steps pass the next one together');
assert.deepEqual(st(mergePrev(five, [2])), [0, 1, 1, 2, 3]);
assert.equal(mergePrev(five, [0]), null);
assert.deepEqual(st(splitSteps(pair, [1])), [0, 1, 2], 'multi-brick step split in placement order');

// homography: corners go to corners; the square's centre lands on the quad's diagonal crossing
const sq = [[0, 0], [100, 0], [100, 80], [0, 80]], quad = [[12, 7], [190, 30], [170, 160], [5, 140]];
const H = homography(sq, quad), near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
sq.forEach((p, i) => assert.ok(near(applyHomography(H, ...p), quad[i]), 'corner ' + i));
const cross = (() => { // intersection of quad[0]-quad[2] and quad[1]-quad[3]
  const [[x1, y1], [x2, y2]] = [quad[0], quad[2]], [[x3, y3], [x4, y4]] = [quad[1], quad[3]];
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / ((x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4));
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
})();
assert.ok(near(applyHomography(H, 50, 40), cross), 'centre → diagonal crossing');
assert.ok(near(applyHomography(homography(sq, sq.map(([x, y]) => [2 * x + 3, 2 * y])), 25, 10), [53, 20]), 'scale + shift');
// photo steps keep their bricks (raw steps: photo mode never compacts)
const raw = bs => bs.map(x => x.step);
const ps = [0, 1, 2, 2].map((s, i) => b('brick-1x1', i, 0, 0, 0, s));
assert.deepEqual(raw(swapSteps(ps, 1, 2)), [0, 2, 1, 1]);
assert.deepEqual(raw(dropStep(ps, 1)), [0, 0, 1, 1], 'removed step joins the one before; later ones move up');
assert.deepEqual(raw(dropStep(ps, 0)), [0, 0, 1, 1], 'first step joins the next');
assert.deepEqual(raw(shiftSteps(ps, [1], -1, 2)), [0, 0, 2, 2]);
assert.equal(shiftSteps(ps, [2], 1, 2), null, 'cannot pass the last photo');

{ // start bricks: all of them, only some, and none left to move
  const st = r => r.bricks.map(x => x.step), five = [0, 1, 2, 3, 4].map(i => b('brick-1x1', i, 0, 0, 0, i));
  assert.deepEqual([st(toBase(five, [0, 1, 2, 3, 4], 0)), toBase(five, [0, 1, 2, 3, 4], 0).base], [[0, 1, 2, 3, 4], 5]);
  const some = toBase(five, [1, 3], 0); // photo 1's brick (step 0) must still be on photo 1 = step base + 0
  assert.deepEqual([st(some), some.base], [[2, 0, 4, 1, 6], 2]);
  assert.equal(toBase(five, [0, 1], 2), null);
}
{
  const near = (a, e) => Object.keys(e).forEach(k => assert.ok(Math.abs(a[k] - e[k]) < 1e-9, k)), q = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
  near(resizeRect(q, 'br', 0.1, -0.1, 0.03), { x: 0.2, y: 0.2, w: 0.5, h: 0.3 });
  near(resizeRect(q, 'tl', -0.5, 0.9, 0.03), { x: 0, y: 0.57, w: 0.6, h: 0.03 });
}

console.log('logic tests passed');
