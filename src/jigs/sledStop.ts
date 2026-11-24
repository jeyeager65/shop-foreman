/**
 * A stop for the crosscut sled's fence, for cutting several pieces to one length: a printed saddle that sits over
 * the top of the fence and is clamped to it by a bolt from behind. Its front leg hangs down the face of the fence
 * to just above the sled's base, and the end of the work butts against that leg's side. It needs no track in the
 * fence: it slides along the top and is tightened where it is wanted.
 *
 * The bolt turns in a nut held in a slot in the back leg and presses on the back of the fence; a scrap of wood or
 * a washer under its end spares the fence.
 *
 * As it sits on the fence: x from the face of the fence the work is against toward its back, y along the fence, z
 * up from the sled's base. It prints lying on its side, its profile on the bed, without supports. Every size not
 * the fence's is a first guess (tune me).
 */
import { type SolidMesh, loadManifold, meshOf } from '@/geometry/solids';
import type { Mm } from '@/model';
import type { PrintObject, PrintSettings } from './threemf';

export const SLED_STOP = {
  /** Along the fence. */
  width: 40,
  /** The front leg's, the bridge's and the back leg's thickness. */
  front: 8,
  bridge: 8,
  back: 16,
  /** The front leg stops this far above the sled's base, and the back leg reaches this far down the fence. */
  offBase: 2,
  backDown: 36,
  /** The bolt's middle below the top of the fence. */
  boltDown: 20,
  /** Looser than the fence by this, so it slides; and added to the bolt's and the nut's sizes. */
  slide: 0.6,
  fit: 0.4,
  /** The nut's slot, from the inside face of the back leg to the slot. */
  nutIn: 5,
};

export const SLED_STOP_PRINT: PrintSettings = { walls: 4, topLayers: 5, bottomLayers: 5, infillPercent: 40, infillPattern: 'gyroid', layerHeight: 0.2 };

export interface SledStop {
  /** The fence: how thick it is (its two layers) and how high it stands above the base. */
  fenceThickness: Mm;
  fenceHeight: Mm;
  /** The clamping bolt's diameter, and its nut across the flats and through. */
  bolt: Mm;
  nutFlats: Mm;
  nutThickness: Mm;
}

/** Why this stop cannot be made; empty when it can. */
export function sledStopProblems(s: SledStop): string[] {
  const k = SLED_STOP;
  if (![s.fenceThickness, s.fenceHeight, s.bolt, s.nutFlats, s.nutThickness].every((v) => v > 0)) return ['Every size must be more than 0.'];
  const found: string[] = [];
  if (s.nutFlats <= s.bolt) found.push("The nut must be wider across its flats than the bolt's diameter.");
  if (s.fenceHeight < k.backDown + 10) found.push(`The fence is too low for this stop: ${k.backDown + 10} mm at least.`);
  if (k.nutIn + s.nutThickness + k.fit > k.back - 4) found.push('That nut is too thick for the stop.');
  if (s.nutFlats + k.fit > k.width - 12) found.push('That nut is too wide for the stop.');
  if (s.nutFlats / Math.sqrt(3) + k.fit > k.boltDown - 4) found.push('That nut is too big: its slot would come through the top of the stop.');
  return found;
}

/** The stop's size as it sits on the fence: across the fence, along it, and up from the base. */
export function sledStopSize(s: SledStop): { across: Mm; along: Mm; high: Mm } {
  const k = SLED_STOP;
  return { across: k.front + s.fenceThickness + k.slide + k.back, along: k.width, high: s.fenceHeight + k.bridge };
}

/** The stop, lying on its side as it prints: its profile on the bed, the fence's length up. */
export async function buildSledStop(s: SledStop, wasmUrl?: string): Promise<SolidMesh> {
  const k = SLED_STOP;
  const { Manifold } = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(solid: T): T => {
    made.push(solid);
    return solid;
  };
  const box = (x: Mm, y: Mm, z: Mm, size: [Mm, Mm, Mm]) => keep(keep(Manifold.cube(size)).translate(x, y, z));
  const over = 0.5;
  const { across, high } = sledStopSize(s);
  const top = s.fenceHeight;
  const backAt = k.front + s.fenceThickness + k.slide;
  const body = keep(
    Manifold.union([
      box(0, 0, k.offBase, [k.front, k.width, high - k.offBase]),
      box(0, 0, top, [across, k.width, k.bridge]),
      box(backAt, 0, top - k.backDown, [k.back, k.width, k.backDown + k.bridge]),
    ]),
  );
  const axis = top - k.boltDown;
  // The bolt's bore through the back leg, along x: a cylinder turned from standing to lying.
  const bore = keep(keep(keep(Manifold.cylinder(k.back + 2 * over, (s.bolt + k.fit) / 2, (s.bolt + k.fit) / 2, 48)).rotate([0, 90, 0])).translate(backAt - over, k.width / 2, axis));
  // The nut's slot, open at the bottom of the back leg: as wide as the nut across its flats, so it cannot turn.
  const [wide, thick] = [s.nutFlats + k.fit, s.nutThickness + k.fit];
  const roof = axis + s.nutFlats / Math.sqrt(3) + k.fit;
  const slot = box(backAt + k.nutIn, (k.width - wide) / 2, top - k.backDown - over, [thick, wide, roof - (top - k.backDown) + over]);
  const cut = keep(body.subtract(keep(Manifold.union([bore, slot]))));
  // On its side: what ran along the fence stands up from the bed, and its height lies along the bed's y.
  const mesh = meshOf(keep(keep(cut.rotate([90, 0, 0])).translate(0, high, 0)));
  for (const solid of made) solid.delete();
  return mesh;
}

export async function buildSledStopObjects(s: SledStop, wasmUrl?: string): Promise<PrintObject[]> {
  return [{ name: 'Sled stop', mesh: await buildSledStop(s, wasmUrl), placements: [{ x: 0, y: 0 }], print: SLED_STOP_PRINT }];
}

/** The stop in words, for its page. `len` writes a length in the shop's units. */
export function sledStopNotes(s: SledStop, len: (mm: Mm) => string): string[] {
  const k = SLED_STOP;
  const { across, high } = sledStopSize(s);
  return [
    `It sits over a fence ${len(s.fenceThickness)} thick and ${len(s.fenceHeight)} high, with ${len(k.slide)} of slack to slide: ${len(across)} across, ${len(k.width)} along the fence and ${len(high)} high. Measure the fence once it is glued up; two layers are seldom exactly twice one.`,
    `The bolt: ${len(s.bolt)} across and about ${len(k.back + 20)} long, with a knob or a wing head, and one nut. Push the nut up into the slot under the back leg and turn the bolt in from behind until it bears on the back of the fence, with a scrap of thin wood under its end.`,
    `The front leg hangs to ${len(k.offBase)} above the base. Butt the end of the work against its side. Set the stop by measuring from the kerf in the sled to that side, tighten it, cut one piece and measure it before cutting the rest.`,
    'Never use it with the rip fence as a second stop, and do not trap a short offcut between the stop and the blade: put the stop on the side of the piece that is kept and held.',
    'It prints lying on its side, without supports.',
  ];
}
