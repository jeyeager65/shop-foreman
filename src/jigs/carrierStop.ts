/**
 * The carrier board's stop: a printed block screwed to the board behind the work, with a bolt through it toward
 * the work. The work rests against the bolt's head; turning the bolt moves the work toward the cut or back from
 * it, a thread's pitch a turn (1 mm for an M6). Two stand behind the work: both turned alike move the cut, one
 * alone turns it.
 *
 * The bolt turns in a nut dropped into a slot in the block's top, which holds it by its flats, and a second nut
 * tightened against the block's back locks it. The block is held by two wood screws into the pilot holes the board
 * has for it (`CARRIER.stop`). It prints standing as it is used, with no supports: the slot is open at the top and
 * the bolt's bore is a short bridge.
 *
 * On the bed and on the board alike: x along the cut, y back from the work, z up. Its front face, toward the work,
 * is at y = 0. Every size is a first guess (tune me).
 */
import { type SolidMesh, loadManifold, meshOf } from '@/geometry/solids';
import type { Mm } from '@/model';
import { CARRIER } from './carrierBoard';
import type { PrintObject, PrintSettings } from './threemf';

export const CARRIER_STOP = {
  /** The block: along the cut, back from the work, and up. */
  length: 44,
  depth: 30,
  height: 20,
  /** The bolt's middle above the board: low, so its head meets thin work too. */
  axis: 8,
  /** The block's front face behind the work's edge with the bolt at the middle of its travel: the bolt's head and some thread. */
  gap: 12,
  /** The nut's slot, from the block's front face to the slot's front. */
  nutBack: 16,
  /** Added to the bolt's diameter for its bore, and to the nut's flats and thickness for its slot. */
  fit: 0.4,
  bedSpacing: 8,
};

/** Solid enough to be screwed down and pushed against. */
export const CARRIER_STOP_PRINT: PrintSettings = { walls: 4, topLayers: 5, bottomLayers: 5, infillPercent: 40, infillPattern: 'gyroid', layerHeight: 0.2 };

export interface CarrierStop {
  /** The bolt's diameter, and its nut across the flats and through. */
  bolt: Mm;
  nutFlats: Mm;
  nutThickness: Mm;
  /** The holes for the two wood screws that hold it down. */
  hole: Mm;
}

/** Where the two screws go through the block, back from its front face: over the board's pilot holes. */
export const carrierStopScrewLine = (): Mm => CARRIER.stop.behind - CARRIER_STOP.gap;

/** Why this stop cannot be made; empty when it can. */
export function carrierStopProblems(s: CarrierStop): string[] {
  const k = CARRIER_STOP;
  if (![s.bolt, s.nutFlats, s.nutThickness, s.hole].every((v) => v > 0)) return ['Every size must be more than 0.'];
  const found: string[] = [];
  if (s.nutFlats <= s.bolt) found.push("The nut must be wider across its flats than the bolt's diameter.");
  // A nut's corners reach further than its flats: below the bolt's middle they must leave a floor under the slot.
  if (k.axis - s.nutFlats / Math.sqrt(3) - k.fit < 1) found.push(`That nut is too big for the block: its corner would come through the underside. ${Math.floor((k.axis - 1 - k.fit) * Math.sqrt(3) * 10) / 10} mm across the flats at most.`);
  if (k.nutBack + s.nutThickness + k.fit > k.depth - 5) found.push('That nut is too thick for the block.');
  // Wood between the nut's slot and each screw's hole.
  if (CARRIER.stop.between / 2 - s.hole / 2 - (s.nutFlats + k.fit) / 2 < 2.5) found.push('The nut and the screws are too close together: a smaller nut, or thinner screws.');
  if (s.hole > 7) found.push('The screw holes are too big for the block: 7 mm at most.');
  return found;
}

/** The block as it prints and stands. */
export async function buildCarrierStop(s: CarrierStop, wasmUrl?: string): Promise<SolidMesh> {
  const k = CARRIER_STOP;
  const { Manifold } = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(solid: T): T => {
    made.push(solid);
    return solid;
  };
  const over = 0.5;
  const body = keep(Manifold.cube([k.length, k.depth, k.height]));
  const mid = k.length / 2;
  const screws = [-0.5, 0.5].map((side) => keep(keep(Manifold.cylinder(k.height + 2 * over, s.hole / 2, s.hole / 2, 48)).translate(mid + side * CARRIER.stop.between, carrierStopScrewLine(), -over)));
  // The bolt's bore, from front to back: a cylinder turned from standing to lying along y.
  const bore = keep(keep(keep(Manifold.cylinder(k.depth + 2 * over, (s.bolt + k.fit) / 2, (s.bolt + k.fit) / 2, 48)).rotate([-90, 0, 0])).translate(mid, -over, k.axis));
  // The nut's slot: as wide as the nut across its flats, so it cannot turn, from under its lowest corner up through the top.
  const [wide, thick] = [s.nutFlats + k.fit, s.nutThickness + k.fit];
  const low = k.axis - s.nutFlats / Math.sqrt(3) - k.fit;
  const slot = keep(keep(Manifold.cube([wide, thick, k.height - low + over])).translate(mid - wide / 2, k.nutBack, low));
  const cut = keep(body.subtract(keep(Manifold.union([...screws, bore, slot]))));
  const mesh = meshOf(cut);
  for (const solid of made) solid.delete();
  return mesh;
}

/** One stop on the bed. */
export async function buildCarrierStopObjects(s: CarrierStop, wasmUrl?: string): Promise<PrintObject[]> {
  return [{ name: 'Carrier board stop', mesh: await buildCarrierStop(s, wasmUrl), placements: [{ x: 0, y: 0 }], print: CARRIER_STOP_PRINT }];
}

/** The stop in words, for its page. `len` writes a length in the shop's units. */
export function carrierStopNotes(s: CarrierStop, len: (mm: Mm) => string): string[] {
  const k = CARRIER_STOP;
  return [
    `Print two. Each is ${len(k.length)} long, ${len(k.depth)} deep and ${len(k.height)} high, and prints standing as it is used, without supports.`,
    `The bolt: ${len(s.bolt)} across, ${len(k.depth + k.gap + 15)} long or a little more, with two nuts. Drop one nut into the slot in the top, turn the bolt in from the front until its head stands about ${len(k.gap)} out, and run the second nut up against the back of the block to lock it once the work is where it should be.`,
    `It is screwed to the carrier board with two pan head wood screws through the holes ${len(CARRIER.stop.between)} apart, into the board's pilot holes, its bolt's head toward the cut edge. The bolt's middle is ${len(k.axis)} above the board, so its head meets work as thin as ${len(Math.ceil(k.axis - s.nutFlats / 2 + 1))}.`,
    'The nut should push into its slot by hand and not turn. If it is loose it still works, with a little slack to take up: always finish by turning the bolt toward the work.',
  ];
}
