import assert from 'node:assert/strict';
import { BUILTIN_PARTS, footprint, buildOccupancy, overlaps, isSupported, canPlace, compactSteps, stepCount,
  defaultName, nearestColorName, snapFromHit, groupParts,
  shifted, rotatedInPlace, validMove, viewAxes, sections, autoSections, toggleSectionAt } from './logic.js';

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

console.log('logic tests passed');
