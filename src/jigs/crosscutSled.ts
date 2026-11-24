/**
 * A small crosscut sled for the table saw: a base that slides on two runners in the saw's mitre slots, with a
 * fence at the end nearest whoever feeds it, which the work rests against, and a rail at the far end that holds
 * the base together once the blade has cut its kerf through it.
 *
 * What makes a sled accurate is cut on the CNC in one setup, all from the base's underside:
 * - a shallow dado for each runner, at the slots' measured places, so the runners are parallel to each other and
 *   to the line the fence is set from;
 * - the fence's screw holes in a line square to the dados: a round hole at one end, which the fence pivots on, and
 *   short slots along the rest, so the fence is close to square as it is screwed on and is then set exactly by a
 *   test cut;
 * - pilot holes in the dados for the runners' screws, and counterbores so no screw head stands below the base.
 *
 * No hole is near the blade's line. The fence and the rail are each two layers glued face to face.
 *
 * It may have a replaceable strip let into its upper face along the blade's line (`KERF_STRIP`); the base is then
 * cut on both faces.
 *
 * Seen from above, as the sled is used: x runs across the saw from the base's left edge, y from the edge nearest
 * the operator (the fence's) toward the far edge, which meets the blade first. The base is cut underside up, so
 * its features are in that face's own view: x counted from the other edge. Every size not measured from the saw is
 * a first guess (tune me).
 */
import { loadManifold, meshOf } from '@/geometry/solids';
import type { Feature, Id, Mm, Part, Point, Vec3 } from '@/model';
import type { PrintObject } from './threemf';

export const SLED = {
  /** The fence and the rail stand this far in from the base's edges. */
  inset: 10,
  /** Screws through the base into the fence and the rail: their clearance hole, and the counterbore for a head. */
  screw: { clear: 6.6, head: 13, headDeep: 4.5 },
  /** How far a fence's slot lets its screw move, in all. */
  slotTravel: 8,
  /** Screws stand this far in from the ends of the fence, no further apart than this, and never nearer the blade than this. */
  screwsFromEnd: 40,
  screwsApart: 150,
  clearOfBlade: 45,
  /** The least base beyond a mitre slot, and the least stock. */
  pastSlot: 25,
  minThickness: 12,
  /** The least there is to cut on: between the fence and the rail. */
  minCapacity: 100,
  /** The blade's kerf as the picture draws it. */
  kerf: 3.2,
};

/**
 * The kerf strip: a strip of thin stock let into the base's upper face along the blade's line, between the fence
 * and the rail, and screwed down. The blade cuts its kerf in the strip, which then backs the cut with no gap; when
 * the kerf is worn wide, or for a cut with the blade tilted, another strip goes in.
 */
export const KERF_STRIP = {
  width: 80,
  /** How much smaller than its recess the strip is, in all, and the corner clipped off it where the bit leaves the recess round. */
  play: 0.4,
  clip: 4,
  /** Its screws: this far each side of the blade's line, no further apart than this along it, this far in from its ends. */
  screwsOut: 28,
  screwsApart: 120,
  screwsFromEnd: 25,
  hole: 4.5,
  /** The least base left under the recess. */
  under: 9,
};

/**
 * The guard: a block glued to the back of the fence where the blade comes through it, so the blade at the end of a
 * cut is inside wood, not in the open where hands are. Layers of the sled's stock glued face to face.
 */
export const SLED_GUARD = { width: 100, layers: 3 };

/** The runners: lengths that fit a printer's bed, each held by two screws from below into pilot holes in its dado. */
export const SLED_RUNNER = {
  /** How deep a runner sits in the base, and how far it stays off the bottom of the saw's slot. */
  dado: 3,
  offBottom: 1,
  /** A piece's length, where its two screws are along it, and the pilot holes they go into. */
  piece: 160,
  screws: [40, 120],
  pilot: 3.5,
  pilotDeep: 9,
};

export interface CrosscutSled {
  /** What it cuts: the room between the fence and the rail. */
  capacity: Mm;
  /** The base to the left of the blade and to the right of it. */
  leftOf: Mm;
  rightOf: Mm;
  /** The saw's mitre slots: their width and depth, and from the blade to the near edge of each. */
  slotWidth: Mm;
  slotDepth: Mm;
  toLeft: Mm;
  toRight: Mm;
  /** How high the fence and the rail stand above the base. */
  fenceHeight: Mm;
  /** A block behind the fence over the blade's way out. */
  guard?: boolean;
  /** A replaceable strip along the blade's line, of stock this thick: the base is then cut on both faces. */
  kerfStrip?: { materialId: Id; thickness: Mm };
}

/** A screw through the base, seen from above. `slot`: its hole is a slot along y, for the fence to be set. */
export interface SledScrew {
  x: Mm;
  y: Mm;
  slot: boolean;
}

/** Where everything is on the base, seen from above. */
export interface SledLayout {
  width: Mm;
  depth: Mm;
  /** The blade's line. */
  blade: Mm;
  /** The middles of the two runners' dados. */
  runners: [Mm, Mm];
  /** The fence and the rail, each from..to along y. */
  fence: { from: Mm; to: Mm };
  rail: { from: Mm; to: Mm };
  screws: SledScrew[];
  /** The runners' pieces, each from this y, and their pilot holes' y. */
  pieces: Mm[];
  pilots: Mm[];
  /** The kerf strip's recess, where there is one, and its screws. */
  strip?: { x0: Mm; x1: Mm; y0: Mm; y1: Mm; screws: Point[] };
}

/** Where the screws stand across a fence: from end to end, none near the blade. */
function screwsAcross(width: Mm, blade: Mm): Mm[] {
  const [from, to] = [SLED.screwsFromEnd, width - SLED.screwsFromEnd];
  const n = Math.max(1, Math.ceil((to - from) / SLED.screwsApart));
  return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n).filter((x) => Math.abs(x - blade) >= SLED.clearOfBlade);
}

export function sledLayout(s: CrosscutSled, thickness: Mm): SledLayout {
  const width = s.leftOf + s.rightOf;
  const thick = 2 * thickness;
  const depth = SLED.inset + thick + s.capacity + thick + SLED.inset;
  const blade = s.leftOf;
  const fence = { from: SLED.inset, to: SLED.inset + thick };
  const rail = { from: depth - SLED.inset - thick, to: depth - SLED.inset };
  const xs = screwsAcross(width, blade);
  // The fence pivots on its right-hand screw; every other one of its screws is in a slot.
  const screws: SledScrew[] = [
    ...xs.map((x, i) => ({ x, y: (fence.from + fence.to) / 2, slot: i < xs.length - 1 })),
    ...xs.map((x) => ({ x, y: (rail.from + rail.to) / 2, slot: false })),
  ];
  const count = Math.max(1, Math.floor(depth / SLED_RUNNER.piece));
  const first = (depth - count * SLED_RUNNER.piece) / 2;
  const pieces = Array.from({ length: count }, (_, i) => first + i * SLED_RUNNER.piece);
  const room = rail.from - fence.to - 2 * KERF_STRIP.screwsFromEnd;
  const along = Math.max(1, Math.ceil(room / KERF_STRIP.screwsApart));
  const strip = s.kerfStrip && {
    x0: blade - KERF_STRIP.width / 2,
    x1: blade + KERF_STRIP.width / 2,
    y0: fence.to,
    y1: rail.from,
    screws: Array.from({ length: along + 1 }, (_, i) => fence.to + KERF_STRIP.screwsFromEnd + (room * i) / along).flatMap((y) => [-1, 1].map((side) => ({ x: blade + side * KERF_STRIP.screwsOut, y }))),
  };
  return {
    width,
    depth,
    blade,
    runners: [blade - s.toLeft - s.slotWidth / 2, blade + s.toRight + s.slotWidth / 2],
    fence,
    rail,
    screws,
    pieces,
    pilots: pieces.flatMap((y) => SLED_RUNNER.screws.map((at) => y + at)),
    ...(strip ? { strip } : {}),
  };
}

/** A runner's size: as wide as the saw's slot, as high as its dado and the slot less a little. */
export const sledRunnerHeight = (s: CrosscutSled): Mm => SLED_RUNNER.dado + s.slotDepth - SLED_RUNNER.offBottom;

/** Why this sled cannot be made; empty when it can. `thickness` is its stock's. */
export function sledProblems(s: CrosscutSled, thickness: Mm): string[] {
  if (!(thickness > 0)) return ["Choose the sled's material."];
  if (![s.capacity, s.leftOf, s.rightOf, s.slotWidth, s.slotDepth, s.toLeft, s.toRight, s.fenceHeight].every((v) => v > 0)) return ['Every size must be more than 0.'];
  const found: string[] = [];
  if (thickness < SLED.minThickness) found.push(`The sled wants stock ${SLED.minThickness} mm thick or more.`);
  if (s.capacity < SLED.minCapacity) found.push(`It must cut ${SLED.minCapacity} mm at least.`);
  const [left, right] = [s.toLeft + s.slotWidth + SLED.pastSlot, s.toRight + s.slotWidth + SLED.pastSlot];
  if (s.leftOf < left) found.push(`The base stops short of the left mitre slot: ${Math.ceil(left)} mm to the left of the blade at least.`);
  if (s.rightOf < right) found.push(`The base stops short of the right mitre slot: ${Math.ceil(right)} mm to the right of the blade at least.`);
  if (Math.min(s.toLeft, s.toRight) < 30) found.push('A mitre slot that near the blade leaves no room for the kerf beside its runner: measure from the blade to the near edge of each slot.');
  if (s.fenceHeight < 50) found.push('The fence must stand 50 mm at least: the blade cuts a notch in it as high as the work.');
  if (s.slotDepth < 4) found.push('The mitre slots are too shallow for a runner.');
  if (s.kerfStrip) {
    if (!(s.kerfStrip.thickness > 0)) found.push("Choose the kerf strip's material.");
    else if (thickness - s.kerfStrip.thickness < KERF_STRIP.under) found.push(`The kerf strip is too thick for this base: it must leave ${KERF_STRIP.under} mm under it.`);
    if (Math.min(s.toLeft, s.toRight) < KERF_STRIP.width / 2 + 5) found.push("The kerf strip would reach over a runner's dado: a mitre slot is too near the blade for it.");
  }
  return found;
}

const OWNER = 'crosscut-sled';
const RIGHT: Vec3 = [1, 0, 0];
const BACK: Vec3 = [0, 0, -1];
const rect = (x0: Mm, y0: Mm, x1: Mm, y1: Mm): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/**
 * What the CNC cuts: the base, underside up. The fence's and the rail's layers are plain strips, ripped on the saw
 * the sled is for, all four at one setting of its fence.
 */
export function sledParts(s: CrosscutSled, materialId: Id, thickness: Mm): Part[] {
  const l = sledLayout(s, thickness);
  // The underside's own view: x from the base's other edge.
  const under = (x: Mm) => l.width - x;
  const { clear, head, headDeep } = SLED.screw;
  const half = SLED.slotTravel / 2;
  const features: Feature[] = [{ id: 'cutout', kind: 'cutout', face: 'A', outline: rect(0, 0, l.width, l.depth) }];
  l.runners.forEach((x, i) => {
    const side = i === 0 ? 'left' : 'right';
    features.push({ id: `dado-runner-${side}`, kind: 'dado', face: 'A', outline: rect(under(x) - s.slotWidth / 2, 0, under(x) + s.slotWidth / 2, l.depth), depth: SLED_RUNNER.dado });
    l.pilots.forEach((y, n) => features.push({ id: `runner-pilot-${side}-${n + 1}`, kind: 'hole', face: 'A', center: { x: under(x), y }, diameter: SLED_RUNNER.pilot, depth: Math.min(SLED_RUNNER.dado + SLED_RUNNER.pilotDeep, thickness - 2) }));
  });
  l.screws.forEach((screw, i) => {
    const at = { x: under(screw.x), y: screw.y };
    if (screw.slot) {
      features.push(
        { id: `dado-fence-slot-seat-${i + 1}`, kind: 'dado', face: 'A', outline: rect(at.x - head / 2, at.y - half - head / 2, at.x + head / 2, at.y + half + head / 2), depth: headDeep },
        { id: `fence-slot-${i + 1}`, kind: 'cutout', face: 'A', outline: rect(at.x - clear / 2, at.y - half - clear / 2, at.x + clear / 2, at.y + half + clear / 2), inside: true },
      );
    } else {
      features.push({ id: `screw-seat-${i + 1}`, kind: 'hole', face: 'A', center: at, diameter: head, depth: headDeep }, { id: `screw-${i + 1}`, kind: 'hole', face: 'A', center: at, diameter: clear, depth: thickness });
    }
  });
  if (l.strip && s.kerfStrip) {
    // The upper face is the other one: the same frame, seen through the base.
    const r = l.strip;
    const strip = s.kerfStrip;
    features.push({ id: 'dado-kerf-strip', kind: 'dado', face: 'B', outline: rect(under(r.x1), r.y0, under(r.x0), r.y1), depth: strip.thickness });
    r.screws.forEach((p, i) => features.push({ id: `kerf-strip-pilot-${i + 1}`, kind: 'hole', face: 'B', center: { x: under(p.x), y: p.y }, diameter: SLED_RUNNER.pilot, depth: Math.min(strip.thickness + SLED_RUNNER.pilotDeep, thickness - 2) }));
  }
  return [
    {
      id: `${OWNER}/base`,
      designObjectId: OWNER,
      name: 'Sled base',
      materialId,
      size: { width: l.width, height: l.depth, thickness },
      features,
      // A plain board of no cabinet: the planner treats it as it does any part with a role.
      role: 'pullOut',
      placement: { origin: [0, thickness, 0], xAxis: RIGHT, yAxis: BACK },
    },
  ];
}

/** The kerf strip's size: its recess's, less a little play. */
export function kerfStripSize(s: CrosscutSled, thickness: Mm): { width: Mm; length: Mm } | undefined {
  const r = sledLayout(s, thickness).strip;
  return r && { width: r.x1 - r.x0 - KERF_STRIP.play, length: r.y1 - r.y0 - KERF_STRIP.play };
}

/**
 * `count` kerf strips: each a strip with its corners clipped and a hole for each screw, countersunk by hand. A
 * strip lies either way round, so it is drawn as seen from above.
 */
export function kerfStripParts(s: CrosscutSled, thickness: Mm, count: number): Part[] {
  const l = sledLayout(s, thickness);
  const size = kerfStripSize(s, thickness);
  const strip = s.kerfStrip;
  if (!l.strip || !size || !strip) return [];
  const { width, length } = size;
  const c = KERF_STRIP.clip;
  const outline: Point[] = [
    { x: c, y: 0 },
    { x: width - c, y: 0 },
    { x: width, y: c },
    { x: width, y: length - c },
    { x: width - c, y: length },
    { x: c, y: length },
    { x: 0, y: length - c },
    { x: 0, y: c },
  ];
  const [dx, dy] = [l.strip.x0 + KERF_STRIP.play / 2, l.strip.y0 + KERF_STRIP.play / 2];
  const holes: Feature[] = l.strip.screws.map((p, i) => ({ id: `screw-${i + 1}`, kind: 'hole', face: 'A', center: { x: p.x - dx, y: p.y - dy }, diameter: KERF_STRIP.hole, depth: strip.thickness }));
  return Array.from({ length: Math.max(1, Math.floor(count) || 1) }, (_, n) => ({
    id: `${OWNER}/kerf-strip-${n + 1}`,
    designObjectId: OWNER,
    name: `Kerf strip ${n + 1}`,
    materialId: strip.materialId,
    size: { width, height: length, thickness: strip.thickness },
    features: [{ id: 'cutout', kind: 'cutout', face: 'A', outline }, ...holes],
    role: 'pullOut',
    shaped: true,
    placement: { origin: [0, thickness, 0], xAxis: RIGHT, yAxis: BACK },
  }));
}

/** The sled in words, for its page. `len` writes a length in the shop's units. */
export function sledNotes(s: CrosscutSled, thickness: Mm, len: (mm: Mm) => string): string[] {
  const l = sledLayout(s, thickness);
  const fenceScrews = l.screws.filter((x) => x.y < l.depth / 2);
  const runner = sledRunnerHeight(s);
  return [
    `The base is ${len(l.width)} across and ${len(l.depth)} from front to back, and cuts work up to ${len(s.capacity)} wide. The fence and the far rail are each two strips ${len(l.width)} by ${len(s.fenceHeight)} of the same stock glued face to face, ${len(2 * thickness)} thick: four strips, ripped on the saw at one setting of its fence, not cut on the CNC. The blade is ${len(s.leftOf)} from the base's left edge.`,
    `The base is cut underside up. In it: a dado ${len(s.slotWidth)} wide and ${len(SLED_RUNNER.dado)} deep for each runner, with ${l.pilots.length} pilot holes; ${fenceScrews.length} holes for the fence's screws, the one at the right-hand end round and the rest slots; ${l.screws.length - fenceScrews.length} for the far rail's. Each is counterbored for its screw's head. None is within ${len(SLED.clearOfBlade)} of the blade's line.`,
    `Runners: ${l.pieces.length} ${l.pieces.length === 1 ? 'piece' : 'pieces'} in each dado, ${len(SLED_RUNNER.piece)} long, ${len(s.slotWidth)} wide and ${len(runner)} high, which leaves ${len(SLED_RUNNER.offBottom)} under them in a slot ${len(s.slotDepth)} deep. Print them (the sled's runner, on this page's list), or rip hardwood or buy bar of that width and no higher. Screw them in from below with countersunk screws no longer than ${len(runner + SLED_RUNNER.pilotDeep - 1)}, their heads under the runner's face.`,
    `Glue up the fence and the rail first, their bottom edges level. Screw the rail on from below with pan head screws and washers (#10: the holes are ${len(SLED.screw.clear)}), drilling a pilot for each into the rail's edge; it only holds the two halves of the base together. Screw the fence on the same way by its round hole and by the slot at its other end only, snug.`,
    'With the blade down, set the sled on the saw with its runners in the slots. Start the saw, raise the blade through the base, and push the sled forward until the blade has cut through the fence to a little over the height of the work. That kerf is the sled\'s cut line.',
    'Square the fence by the five-cut test: take a scrap about a foot square, cut one edge, turn that edge to the fence and cut the next, and so round all four; then cut a strip off the first edge again. Measure the strip\'s width at its two ends. The difference is four times the fence\'s error over that length: loosen the slot\'s screw, tap that end of the fence by a quarter of the difference over the same length, tighten, and cut again. When the strip is the same at both ends, drive the screws in the other slots, and one more through the base beside the last slot to pin it.',
    ...(l.strip && s.kerfStrip
      ? [
          `The kerf strip: ${len(l.strip.x1 - l.strip.x0 - KERF_STRIP.play)} by ${len(l.strip.y1 - l.strip.y0 - KERF_STRIP.play)}, ${len(s.kerfStrip.thickness)} thick, in a recess in the base's upper face between the fence and the rail, so the base is cut on both faces: the CNC's files have a second setup, turned over on pins. Countersink the strip's ${l.strip.screws.length} holes by hand and screw it down with short countersunk screws, their heads below its face; they are ${len(KERF_STRIP.screwsOut)} from the blade's line. Fit a strip before the blade is raised through the base. Keep one for each angle the blade is tilted to, and change it when its kerf is worn wide.`,
        ]
      : []),
    `The fence must stand above the blade where it comes through: keep ${len(30)} of fence over the cut, and lower the blade to just over the work.`,
    s.guard
      ? `The guard: ${SLED_GUARD.layers} pieces of the sled's stock ${len(SLED_GUARD.width)} by ${len(s.fenceHeight)}, cut on the saw and glued face to face into a block ${len(SLED_GUARD.layers * thickness)} deep. Glue it to the back of the fence, centred on the blade's line, with no screw or nail in it. Stop pushing when the cut is through: the blade must stay inside the block, which is ${len(SLED_GUARD.layers * thickness)} of travel past the back of the fence. A stop block clamped to the saw's table or its outfeed, which the sled meets, makes sure of it.`
      : 'Mark where the blade leaves the back of the fence and keep hands away from it; a block glued over that place is better.',
  ];
}

const RUNNER_COLOR = 0x3f6fb5;
const FENCE_COLOR = 0xc79a5b;
const STRIP_COLOR = 0x7a5a3a;
const GUARD_COLOR = 0xb5382e;

/** The sled's picture, as it stands on the saw: the base with its kerf, the fence and the rail on it, the runners under it. */
export async function sledObjects(s: CrosscutSled, thickness: Mm, wasmUrl?: string): Promise<PrintObject[]> {
  const { Manifold } = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(solid: T): T => {
    made.push(solid);
    return solid;
  };
  const box = (x: Mm, y: Mm, z: Mm, size: [Mm, Mm, Mm]) => keep(keep(Manifold.cube(size)).translate(x, y, z));
  const l = sledLayout(s, thickness);
  const runner = sledRunnerHeight(s);
  // z is up from the saw's table, which the base lies on: the runners hang below it. The kerf is drawn as high as a cut.
  const kerfHigh = thickness + Math.min(s.fenceHeight - 30, 45);
  const kerf = box(l.blade - SLED.kerf / 2, -1, -1, [SLED.kerf, l.depth + 2, kerfHigh + 1]);
  const dados = l.runners.map((x) => box(x - s.slotWidth / 2, -1, -1, [s.slotWidth, l.depth + 2, SLED_RUNNER.dado + 1]));
  const recess = l.strip && s.kerfStrip ? [box(l.strip.x0, l.strip.y0, thickness - s.kerfStrip.thickness, [l.strip.x1 - l.strip.x0, l.strip.y1 - l.strip.y0, s.kerfStrip.thickness + 1])] : [];
  const base = keep(box(0, 0, 0, [l.width, l.depth, thickness]).subtract(keep(Manifold.union([kerf, ...dados, ...recess]))));
  const uprights = keep(
    keep(Manifold.union([box(0, l.fence.from, thickness, [l.width, l.fence.to - l.fence.from, s.fenceHeight]), box(0, l.rail.from, thickness, [l.width, l.rail.to - l.rail.from, s.fenceHeight])])).subtract(kerf),
  );
  const runners = keep(Manifold.union(l.runners.flatMap((x) => l.pieces.map((y) => box(x - s.slotWidth / 2, y + 0.5, SLED_RUNNER.dado - runner, [s.slotWidth, SLED_RUNNER.piece - 1, runner])))));
  const objects: PrintObject[] = [
    { name: 'Sled base', mesh: meshOf(base), placements: [{ x: 0, y: 0 }] },
    { name: 'Fence and far rail', mesh: meshOf(uprights), placements: [{ x: 0, y: 0 }], look: { color: FENCE_COLOR } },
    { name: 'Runners', mesh: meshOf(runners), placements: [{ x: 0, y: 0 }], look: { color: RUNNER_COLOR } },
  ];
  if (s.guard) {
    const deep = SLED_GUARD.layers * thickness;
    objects.push({ name: 'Guard', mesh: meshOf(box(l.blade - SLED_GUARD.width / 2, l.fence.from - deep, thickness, [SLED_GUARD.width, deep, s.fenceHeight])), placements: [{ x: 0, y: 0 }], look: { color: GUARD_COLOR } });
  }
  if (l.strip && s.kerfStrip) {
    const p = KERF_STRIP.play / 2;
    const strip = keep(box(l.strip.x0 + p, l.strip.y0 + p, thickness - s.kerfStrip.thickness, [l.strip.x1 - l.strip.x0 - 2 * p, l.strip.y1 - l.strip.y0 - 2 * p, s.kerfStrip.thickness]).subtract(kerf));
    objects.push({ name: 'Kerf strip', mesh: meshOf(strip), placements: [{ x: 0, y: 0 }], look: { color: STRIP_COLOR } });
  }
  for (const solid of made) solid.delete();
  return objects;
}
