import { describe, expect, it } from 'vitest';
import { loadGCodeTools } from '@/gcode/gcodeTools';
import { CARRIER, type CarrierBoard, carrierLead, carrierNotes, carrierParts, carrierPilotDepth, carrierProblems, carrierSetups, carrierSize } from '@/jigs/carrierBoard';
import { CARRIER_STOP, CARRIER_STOP_PRINT, buildCarrierStop, carrierStopProblems, carrierStopScrewLine } from '@/jigs/carrierStop';
import { jigItems } from '@/jigs/catalog';
import { createStarterShopProfile } from '@/libraries';

/** The table saw carrier board: a board whose edge is the cut line, with holes for two clamps and two stops. */
describe('the table saw carrier board', () => {
  const clamp = { holesAlong: 22, holesAcross: 25, reach: 95, handle: 70, baseWidth: 35, height: 64 };
  const board: CarrierBoard = { along: 508, back: 254, turned: true, clamp, clampBack: 60, pilot: 3.5 };
  const holesOf = (c: CarrierBoard) => carrierParts(c, 'm', 18)[0]!.features.flatMap((f) => (f.kind === 'hole' ? [f] : []));

  it('is as long as the work and a clamp at each end, and as wide as the work turned and the stops behind it', () => {
    // A clamp's base stands 65 outside the work's end and its handle 70 beyond that, with 5 to spare.
    expect(carrierLead(board)).toBe(140);
    expect(carrierSize(board)).toEqual({ length: 508 + 280, width: CARRIER.trim + 508 + CARRIER.stop.behind + CARRIER.behindStops });
    // Not turned, it is only as wide as the work is.
    expect(carrierSize({ ...board, turned: false }).width).toBe(CARRIER.trim + 254 + CARRIER.stop.behind + CARRIER.behindStops);
    const [part] = carrierParts(board, 'm', 18);
    expect([part!.size.width, part!.size.height, part!.size.thickness]).toEqual([788, 564, 18]);
  });

  it('has the work both ways round from the same end, so one clamp serves both', () => {
    const [long, turned] = carrierSetups(board);
    expect([long!.along, long!.back, turned!.along, turned!.back]).toEqual([508, 254, 254, 508]);
    expect(turned!.clamps[0]).toEqual(long!.clamps[0]);
    // Each clamp presses 30 in from an end of the work, its base 60 back from the trimmed edge.
    expect(long!.clamps.map((p) => [p.x, p.y])).toEqual([[75, 66], [140 + 508 + 65, 66]]);
    expect(turned!.clamps[1]!.x).toBe(140 + 254 + 65);
    // The stops are behind the work's back edge, a fifth of its length in from each end.
    expect(long!.stops.map((p) => [Math.round(p.x * 10) / 10, p.y])).toEqual([[241.6, 6 + 254 + 22], [546.4, 6 + 254 + 22]]);
    expect(turned!.stops.every((p) => p.y === 6 + 508 + 22)).toBe(true);
    // A square piece is the same both ways: one way round.
    expect(carrierSetups({ ...board, back: 508 })).toHaveLength(1);
  });

  it('drills four pilot holes for each place a clamp stands and two for each stop, none through the board', () => {
    // Three clamp places (one shared) and four stops.
    const holes = holesOf(board);
    expect(holes).toHaveLength(3 * 4 + 4 * 2);
    expect(holesOf({ ...board, turned: false })).toHaveLength(2 * 4 + 2 * 2);
    expect(new Set(holes.map((h) => h.diameter))).toEqual(new Set([3.5]));
    expect(holes.every((h) => h.depth === 12 && h.face === 'A')).toBe(true);
    expect(carrierPilotDepth(12.3)).toBeCloseTo(9.3);
    // Every hole is on the board, and a clamp's are its base's pattern.
    const { length, width } = carrierSize(board);
    expect(holes.every((h) => h.center.x > 10 && h.center.x < length - 10 && h.center.y > 10 && h.center.y < width - 10)).toBe(true);
    const first = holes.slice(0, 4).map((h) => [h.center.x, h.center.y]);
    expect(first).toEqual([[64, 53.5], [64, 78.5], [86, 53.5], [86, 78.5]]);
  });

  it('says what cannot be made', () => {
    expect(carrierProblems(board, 18)).toEqual([]);
    expect(carrierProblems(board, 0)).toEqual(["Choose the board's material."]);
    expect(carrierProblems(board, 9)[0]).toMatch(/12 mm thick or more/);
    expect(carrierProblems({ ...board, back: 100 }, 18)[0]).toMatch(/too short along the cut .* either way round/);
    expect(carrierProblems({ ...board, back: 100, turned: false }, 18)).toEqual([]);
    expect(carrierProblems({ ...board, back: 60, turned: false }, 18)[0]).toMatch(/does not reach back under the clamps/);
    expect(carrierProblems({ ...board, clampBack: 30 }, 18)[0]).toMatch(/too near the cut edge/);
    expect(carrierProblems({ ...board, pilot: 0 }, 18)).toEqual(['Every size must be more than 0.']);
  });

  it('says which way up the work goes for the way the blade tilts', () => {
    const len = (mm: number) => `${mm} mm`;
    expect(carrierNotes(board, 18, 'right', len).join(' ')).toMatch(/upper face of the work comes out the smaller.*goes face up/);
    expect(carrierNotes(board, 18, 'left', len).join(' ')).toMatch(/upper face of the work comes out the larger.*goes face down/);
    expect(carrierNotes(board, 18, 'right', len)[0]).toBe('The board is 788 mm long and 564 mm wide as the CNC cuts it, 6 mm over at its cut edge. It carries work 508 mm along the cut and 254 mm back from it, or 254 mm along the cut and 508 mm back from it.');
  });

  it('has a printed stop: a block with a bolt through it in a nut held by its flats, over two of the board\'s holes', async () => {
    const stop = { bolt: 6, nutFlats: 10, nutThickness: 5, hole: 5.2 };
    expect(carrierStopProblems(stop)).toEqual([]);
    // Its screws are 10 behind its front face, which stands 12 behind the work: over the board's holes, 22 behind it.
    expect(carrierStopScrewLine() + CARRIER_STOP.gap).toBe(CARRIER.stop.behind);
    const mesh = await buildCarrierStop(stop);
    const at = (k: number) => Array.from(mesh.positions).filter((_, n) => n % 3 === k);
    expect([0, 1, 2].map((k) => [Math.min(...at(k)), Math.max(...at(k))])).toEqual([[0, 44], [0, 30], [0, 20]]);
    // Less than the whole block by the two screw holes, the bolt's bore and the nut's slot, about.
    const whole = 44 * 30 * 20;
    const holes = 2 * Math.PI * 2.6 ** 2 * 20 + Math.PI * 3.2 ** 2 * 30 + 10.4 * 5.4 * (20 - (8 - 10 / Math.sqrt(3) - 0.4));
    expect(mesh.volume).toBeGreaterThan(whole - holes - 5);
    expect(mesh.volume).toBeLessThan(whole - holes + 250);
    expect(carrierStopProblems({ ...stop, nutFlats: 14 })[0]).toMatch(/too big for the block/);
    expect(carrierStopProblems({ ...stop, nutFlats: 5 })).toEqual(["The nut must be wider across its flats than the bolt's diameter."]);
    expect(carrierStopProblems({ ...stop, hole: 0 })).toEqual(['Every size must be more than 0.']);
    const item = jigItems(createStarterShopProfile()).find((i) => i.id === 'carrier-stop')!;
    expect([item.made, item.untested, item.problems(item.defaults)]).toEqual(['print', true, []]);
    const [object] = await item.build(item.defaults);
    expect(object!.print).toEqual(CARRIER_STOP_PRINT);
    expect(item.notes!(item.defaults)[0]).toMatch(/^Print two\./);
  });

  it('is on the Jigs page, and its G-code parses on the starter machine', async () => {
    const shop = createStarterShopProfile();
    const item = jigItems(shop).find((i) => i.id === 'carrier-board')!;
    expect([item.group, item.made, item.untested, item.single, item.problems(item.defaults)]).toEqual(['Jigs', 'cnc', true, true, []]);
    const objects = await item.build(item.defaults);
    // The picture: the board with its holes, and the work, the stops, the clamps and their handles on it.
    expect(objects.map((o) => o.name)).toEqual(['Carrier board', 'The work', 'Stops', 'Bolts and clamps', 'Clamp handles']);
    for (const o of objects) expect(o.mesh.volume).toBeGreaterThan(0);
    const t = shop.materialCatalog.find((m) => m.id === item.defaults.materialId)!.measuredThickness.mm;
    expect(objects[0]!.mesh.volume).toBeCloseTo(788 * 564 * t - 20 * Math.PI * 1.75 ** 2 * 12, -3);
    expect(objects[1]!.look!.opacity).toBeLessThan(1);
    const files = item.gcode!(item.defaults, 1, shop.activeMachineId);
    expect(files.length).toBeGreaterThan(0);
    const parser = new (loadGCodeTools().GCodeParser)();
    for (const f of files) await parser.parseString(f.text!);
    expect(parser.events.filter((e) => e.kind === 'alarm')).toEqual([]);
    // The pilot holes are drilled 12 mm into a board 18 mm or so thick, never through it.
    expect(files.map((f) => f.text).join('\n')).toMatch(/Z-12(\.0+)?\b/);
  }, 120000);
});
