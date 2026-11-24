/**
 * A printed runner for the crosscut sled: a bar that sits in a dado in the sled's underside and slides in the saw's
 * mitre slot. It is made in short lengths that fit any printer's bed, laid end to end in the dado, each held by two
 * countersunk screws from below into the pilot holes the sled has for it (`SLED_RUNNER`).
 *
 * The part of it in the dado is as wide as the saw's slot, which the dado is cut to; the part in the slot is a
 * little narrower, by a fit that is typed. Half-way along is a slit with a small screw hole in it: a countersunk
 * screw driven into that hole wedges the slit open and widens the runner there, to take up play in a slot that is
 * wider than it was measured.
 *
 * It prints with the face that goes against the sled on the bed, the countersinks uppermost, without supports.
 * x across the runner, y along it, z up from the bed. Every size not the saw's is a first guess (tune me).
 */
import { type SolidMesh, loadManifold, meshOf } from '@/geometry/solids';
import type { Mm } from '@/model';
import { SLED_RUNNER } from './crosscutSled';
import type { PrintObject, PrintSettings } from './threemf';

export const RUNNER = {
  /** A countersink: how much wider than its screw's hole, and its depth (a cone of 90 degrees). */
  sink: { wider: 4.5, deep: 2.25 },
  /** The slit that a screw spreads: its width and length, and the hole in it for that screw. */
  slit: { width: 1, length: 50, hole: 3.2 },
  bedSpacing: 8,
};

/** Solid: it is screwed down hard and it wears. */
export const RUNNER_PRINT: PrintSettings = { walls: 4, topLayers: 5, bottomLayers: 5, infillPercent: 60, infillPattern: 'gyroid', layerHeight: 0.2 };

export interface SledRunner {
  /** The saw's mitre slot. */
  slotWidth: Mm;
  slotDepth: Mm;
  /** How much narrower than the slot the runner is where it slides in it. */
  fit: Mm;
  /** The holes for the two screws that hold it. */
  hole: Mm;
  /** With the slit and its screw hole, to widen it in place. */
  spread: boolean;
}

/** A runner's height: its dado's depth and the slot's, less what it stays off the slot's bottom. */
export const runnerHeight = (r: SledRunner): Mm => SLED_RUNNER.dado + r.slotDepth - SLED_RUNNER.offBottom;

/** Why this runner cannot be made; empty when it can. */
export function sledRunnerProblems(r: SledRunner): string[] {
  if (![r.slotWidth, r.slotDepth, r.hole].every((v) => v > 0) || r.fit < 0) return ['Every size must be more than 0, and the fit not less.'];
  const found: string[] = [];
  if (r.fit > 1) found.push('A fit over 1 mm is a loose runner: the sled would not cut twice in the same place.');
  if (r.hole + RUNNER.sink.wider > r.slotWidth - r.fit - 3) found.push('The screws are too big for a runner this narrow.');
  if (r.slotDepth < 4) found.push('The mitre slot is too shallow for a runner.');
  return found;
}

/** One length of runner as it prints. */
export async function buildSledRunner(r: SledRunner, wasmUrl?: string): Promise<SolidMesh> {
  const { Manifold } = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(solid: T): T => {
    made.push(solid);
    return solid;
  };
  const over = 0.5;
  const [w, length, h] = [r.slotWidth, SLED_RUNNER.piece, runnerHeight(r)];
  const narrow = w - r.fit;
  const body = keep(Manifold.union([keep(Manifold.cube([w, length, SLED_RUNNER.dado])), keep(keep(Manifold.cube([narrow, length, h - SLED_RUNNER.dado])).translate(r.fit / 2, 0, SLED_RUNNER.dado))]));
  // A screw's hole from the bed up, opening into a cone under the uppermost face for its head.
  const screw = (y: Mm, hole: Mm) => [
    keep(keep(Manifold.cylinder(h + 2 * over, hole / 2, hole / 2, 48)).translate(w / 2, y, -over)),
    keep(keep(Manifold.cylinder(RUNNER.sink.deep + over, hole / 2, hole / 2 + RUNNER.sink.deep + over, 48)).translate(w / 2, y, h - RUNNER.sink.deep)),
  ];
  const cuts = SLED_RUNNER.screws.flatMap((y) => screw(y, r.hole));
  if (r.spread) {
    const { width, length: long, hole } = RUNNER.slit;
    cuts.push(keep(keep(Manifold.cube([width, long, h + 2 * over])).translate((w - width) / 2, (length - long) / 2, -over)), ...screw(length / 2, hole));
  }
  const mesh = meshOf(keep(body.subtract(keep(Manifold.union(cuts)))));
  for (const solid of made) solid.delete();
  return mesh;
}

/** One length on the bed. */
export async function buildSledRunnerObjects(r: SledRunner, wasmUrl?: string): Promise<PrintObject[]> {
  return [{ name: 'Sled runner', mesh: await buildSledRunner(r, wasmUrl), placements: [{ x: 0, y: 0 }], print: RUNNER_PRINT }];
}

/** The runner in words, for its page. `len` writes a length in the shop's units. */
export function sledRunnerNotes(r: SledRunner, len: (mm: Mm) => string): string[] {
  const h = runnerHeight(r);
  return [
    `One length: ${len(SLED_RUNNER.piece)} long, ${len(r.slotWidth)} wide where it sits in the sled and ${len(r.slotWidth - r.fit)} where it slides in the saw's slot, ${len(h)} high. The crosscut sled's page says how many it takes: four for a sled up to about ${len(3 * SLED_RUNNER.piece)} from front to back, two in each dado.`,
    `Each is held by two countersunk screws from below, ${len(SLED_RUNNER.screws[1]! - SLED_RUNNER.screws[0]!)} apart, into the sled's pilot holes: no longer than ${len(h + SLED_RUNNER.pilotDeep - 1)}, their heads below the runner's face.`,
    'Try one length in the saw\'s slot before printing the rest. It should slide from end to end with no play sideways. If it binds, type a bigger fit; if it rattles, a smaller one. A slot is seldom the same width all along: fit it to the tightest place.',
    ...(r.spread ? [`The slit in the middle is for taking up play once the sled is together: a small countersunk screw driven into the hole in it (${len(RUNNER.slit.hole)}) wedges the runner wider there. A quarter turn at a time.`] : []),
    'It prints with the wide face on the bed and the countersinks up, without supports. A little wax on it and in the slots makes the sled glide.',
  ];
}
