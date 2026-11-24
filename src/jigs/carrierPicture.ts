/**
 * The carrier board's picture: the board with its pilot holes, and on it, for the work the first way round, the
 * work hanging over the cut edge, the two stops behind it and a toggle clamp at each end. The clamps are drawn as
 * plain blocks of the sizes typed, to show where they stand and how high: they are bought, not made.
 *
 * x runs along the cut, y back from the cut edge, z up from the saw's table.
 */
import { loadManifold, meshOf } from '@/geometry/solids';
import type { Mm, Part } from '@/model';
import { CARRIER, type CarrierBoard, carrierLead, carrierSetups } from './carrierBoard';
import { CARRIER_STOP, carrierStopScrewLine } from './carrierStop';
import type { PrintObject } from './threemf';

const WORK = { color: 0xe8dcc0, opacity: 0.55, thickness: 19, over: 3 };
const STEEL = 0x9aa3ad;
const CLAMP_RED = 0xb5382e;
const STOP_COLOR = 0x3f6fb5;
/** The picture's bolt, and the plain shapes a clamp is drawn with. */
const BOLT = { diameter: 6, head: 10, headLength: 5 };
const CLAMP_LOOK = { plate: 3, bar: { width: 9, thickness: 6 }, spindle: 8 };

export async function carrierObjects(c: CarrierBoard, board: Part, wasmUrl?: string): Promise<PrintObject[]> {
  const { Manifold } = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(solid: T): T => {
    made.push(solid);
    return solid;
  };
  const box = (x: Mm, y: Mm, z: Mm, size: [Mm, Mm, Mm]) => keep(keep(Manifold.cube(size)).translate(x, y, z));
  const t = board.size.thickness;
  const over = 0.5;

  const holes = board.features.flatMap((f) => (f.kind === 'hole' ? [keep(keep(Manifold.cylinder(f.depth + over, f.diameter / 2, f.diameter / 2, 24)).translate(f.center.x, f.center.y, t - f.depth))] : []));
  const slab = box(0, 0, 0, [board.size.width, board.size.height, t]);
  const drilled = holes.length ? keep(slab.subtract(keep(Manifold.union(holes)))) : slab;

  const [setup] = carrierSetups(c);
  const lead = carrierLead(c);
  const work = box(lead, CARRIER.trim - WORK.over, t, [setup!.along, setup!.back + WORK.over, WORK.thickness]);

  const k = CARRIER_STOP;
  const blocks = setup!.stops.map((m) => box(m.x - k.length / 2, m.y - carrierStopScrewLine(), t, [k.length, k.depth, k.height]));
  // Each bolt lies along y: its head against the work's back edge, its thread through the block and a little out behind.
  const lying = (length: Mm, diameter: Mm, x: Mm, y: Mm) => keep(keep(keep(Manifold.cylinder(length, diameter / 2, diameter / 2, 24)).rotate([-90, 0, 0])).translate(x, y, t + k.axis));
  const backEdge = CARRIER.trim + setup!.back;
  const bolts = setup!.stops.flatMap((m) => [lying(BOLT.headLength, BOLT.head, m.x, backEdge), lying(k.gap + k.depth + 8, BOLT.diameter, m.x, backEdge)]);

  // A clamp: its base plate, a body standing on it, a bar forward to the spindle that presses on the work, and its handle back.
  const g = c.clamp;
  const top = t + WORK.thickness + 14;
  const clamps = setup!.clamps.flatMap((m, i) => {
    const toward = i === 0 ? 1 : -1;
    const span = (from: Mm, to: Mm) => [Math.min(from, to), Math.abs(to - from)] as const;
    const [barX, barLength] = span(m.x, m.x + toward * (g.reach + CLAMP_LOOK.spindle));
    const [handleX, handleLength] = span(m.x, m.x - toward * g.handle);
    const press = m.x + toward * g.reach;
    return [
      box(m.x - (g.holesAlong + 16) / 2, m.y - g.baseWidth / 2, t, [g.holesAlong + 16, g.baseWidth, CLAMP_LOOK.plate]),
      box(m.x - 10, m.y - 8, t, [20, 16, Math.min(g.height, top - t + CLAMP_LOOK.bar.thickness)]),
      box(barX, m.y - CLAMP_LOOK.bar.width / 2, top, [barLength, CLAMP_LOOK.bar.width, CLAMP_LOOK.bar.thickness]),
      keep(keep(Manifold.cylinder(top - (t + WORK.thickness), CLAMP_LOOK.spindle / 2, CLAMP_LOOK.spindle / 2, 24)).translate(press, m.y, t + WORK.thickness)),
    ].concat([box(handleX, m.y - 7, top + 2, [handleLength, 14, 8])]);
  });
  const handles = setup!.clamps.map((_, i) => clamps[i * 5 + 4]!);
  const metal = clamps.filter((solid) => !handles.includes(solid));

  const objects: PrintObject[] = [
    { name: board.name, mesh: meshOf(drilled), placements: [{ x: 0, y: 0 }] },
    { name: 'The work', mesh: meshOf(work), placements: [{ x: 0, y: 0 }], look: { color: WORK.color, opacity: WORK.opacity } },
    { name: 'Stops', mesh: meshOf(keep(Manifold.union(blocks))), placements: [{ x: 0, y: 0 }], look: { color: STOP_COLOR } },
    { name: 'Bolts and clamps', mesh: meshOf(keep(Manifold.union([...bolts, ...metal]))), placements: [{ x: 0, y: 0 }], look: { color: STEEL } },
    { name: 'Clamp handles', mesh: meshOf(keep(Manifold.union(handles))), placements: [{ x: 0, y: 0 }], look: { color: CLAMP_RED } },
  ];
  for (const solid of made) solid.delete();
  return objects;
}
