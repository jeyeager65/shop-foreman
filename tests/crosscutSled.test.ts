import { describe, expect, it } from 'vitest';
import { loadGCodeTools } from '@/gcode/gcodeTools';
import { jigItems } from '@/jigs/catalog';
import { type CrosscutSled, KERF_STRIP, SLED, SLED_RUNNER, kerfStripParts, kerfStripSize, sledLayout, sledNotes, sledParts, sledProblems, sledRunnerHeight } from '@/jigs/crosscutSled';
import { SLED_STOP_PRINT, type SledStop, buildSledStop, sledStopProblems, sledStopSize } from '@/jigs/sledStop';
import { RUNNER_PRINT, type SledRunner, buildSledRunner, runnerHeight, sledRunnerProblems } from '@/jigs/sledRunner';
import { createStarterShopProfile } from '@/libraries';

/** The table saw crosscut sled: a base on runners with a fence that is set square by a test cut. */
describe('the table saw crosscut sled', () => {
  const sled: CrosscutSled = { capacity: 350, leftOf: 300, rightOf: 300, slotWidth: 19, slotDepth: 9.5, toLeft: 108, toRight: 133, fenceHeight: 76 };
  const t = 18;
  const l = sledLayout(sled, t);
  const [base] = sledParts(sled, 'm', t);
  const features = base!.features;

  it('is as deep as what it cuts, a fence and a rail of two layers, and their distance in from its edges', () => {
    expect([l.width, l.depth, l.blade]).toEqual([600, 10 + 36 + 350 + 36 + 10, 300]);
    expect([l.fence, l.rail]).toEqual([{ from: 10, to: 46 }, { from: 396, to: 432 }]);
    expect([base!.size.width, base!.size.height, base!.size.thickness]).toEqual([600, 442, 18]);
    // The CNC cuts the base only.
    expect(sledParts(sled, 'm', t)).toHaveLength(1);
  });

  it('has a dado for each runner where the saw\'s slots are, drawn in the underside\'s own view', () => {
    // From above: the left slot's middle 108 + 9.5 left of the blade, the right one's 133 + 9.5 right of it.
    expect(l.runners).toEqual([182.5, 442.5]);
    const dados = features.flatMap((f) => (f.kind === 'dado' && f.id.startsWith('dado-runner') ? [f] : []));
    const spans = dados.map((d) => [Math.min(...d.outline.map((p) => p.x)), Math.max(...d.outline.map((p) => p.x)), Math.min(...d.outline.map((p) => p.y)), Math.max(...d.outline.map((p) => p.y)), d.depth]);
    // Underside up, x is counted from the other edge: the left runner is at 600 - 182.5; each runs out through both ends.
    expect(spans).toEqual([
      [408, 427, 0, 442, 3],
      [148, 167, 0, 442, 3],
    ]);
    // Two pieces of runner in each, centred, with two pilot holes a piece in the dado's floor.
    expect(l.pieces).toEqual([61, 221]);
    expect(l.pilots).toEqual([101, 181, 261, 341]);
    const pilots = features.flatMap((f) => (f.kind === 'hole' && f.id.startsWith('runner-pilot') ? [f] : []));
    expect(pilots).toHaveLength(8);
    expect(pilots.every((p) => p.diameter === SLED_RUNNER.pilot && p.depth === 12 && (p.center.x === 417.5 || p.center.x === 157.5))).toBe(true);
    // A runner fills its dado and the saw's slot, less a little under it.
    expect(sledRunnerHeight(sled)).toBe(3 + 9.5 - 1);
  });

  it('pivots its fence on one screw and has the rest in slots, with no screw near the blade', () => {
    const fence = l.screws.filter((s) => s.y < 100);
    const rail = l.screws.filter((s) => s.y > 100);
    expect(fence.map((s) => [Math.round(s.x), s.slot])).toEqual([[40, true], [170, true], [430, true], [560, false]]);
    expect(rail.map((s) => [Math.round(s.x), s.slot])).toEqual([[40, false], [170, false], [430, false], [560, false]]);
    expect(l.screws.every((s) => Math.abs(s.x - l.blade) >= SLED.clearOfBlade)).toBe(true);
    // Both lines are along the middles of the fence and the rail: square to the runners' dados.
    expect([...new Set(fence.map((s) => s.y))]).toEqual([28]);
    expect([...new Set(rail.map((s) => s.y))]).toEqual([414]);
    // A slot is an opening through the base, 8 longer than it is wide, in a seat for the screw's head; a round hole has a round seat.
    const slots = features.flatMap((f) => (f.kind === 'cutout' && f.inside ? [f] : []));
    expect(slots).toHaveLength(3);
    const size = (outline: { x: number; y: number }[]) => [Math.max(...outline.map((p) => p.x)) - Math.min(...outline.map((p) => p.x)), Math.max(...outline.map((p) => p.y)) - Math.min(...outline.map((p) => p.y))].map((v) => Math.round(v * 10) / 10);
    expect(size(slots[0]!.outline)).toEqual([6.6, 14.6]);
    const seats = features.flatMap((f) => (f.kind === 'dado' && f.id.startsWith('dado-fence-slot-seat') ? [f] : []));
    expect(seats.map((s) => [...size(s.outline), s.depth])).toEqual([[13, 21, 4.5], [13, 21, 4.5], [13, 21, 4.5]]);
    const round = features.flatMap((f) => (f.kind === 'hole' && f.id.startsWith('screw') ? [f] : []));
    expect(round.map((h) => [h.diameter, h.depth]).slice(0, 2)).toEqual([[13, 4.5], [6.6, 18]]);
    expect(round).toHaveLength(2 * 5);
    // The pivot is at the right-hand end seen from above: nearest x = 0 in the underside's view.
    expect(round[0]!.center).toEqual({ x: 40, y: 28 });
  });

  it('keeps every screw clear of the blade wherever the blade is', () => {
    for (const leftOf of [200, 250, 333, 420]) {
      const other = sledLayout({ ...sled, leftOf }, t);
      expect(other.screws.every((s) => Math.abs(s.x - leftOf) >= SLED.clearOfBlade)).toBe(true);
      expect(other.screws.filter((s) => !s.slot && s.y < 100)).toHaveLength(1);
    }
  });

  it('says what cannot be made', () => {
    expect(sledProblems(sled, t)).toEqual([]);
    expect(sledProblems(sled, 0)).toEqual(["Choose the sled's material."]);
    expect(sledProblems(sled, 9)[0]).toMatch(/12 mm thick or more/);
    expect(sledProblems({ ...sled, leftOf: 120 }, t)[0]).toMatch(/stops short of the left mitre slot: 152 mm/);
    expect(sledProblems({ ...sled, rightOf: 120 }, t)[0]).toMatch(/stops short of the right mitre slot: 177 mm/);
    expect(sledProblems({ ...sled, capacity: 50 }, t)[0]).toMatch(/must cut 100 mm at least/);
    expect(sledProblems({ ...sled, fenceHeight: 40 }, t)[0]).toMatch(/must stand 50 mm at least/);
    expect(sledProblems({ ...sled, slotDepth: 0 }, t)).toEqual(['Every size must be more than 0.']);
  });

  it('has printed runners: lengths that fill the dado and slide in the slot, with the sled\'s screw spacing', async () => {
    const runner: SledRunner = { slotWidth: 19, slotDepth: 9.5, fit: 0.2, hole: 4.5, spread: true };
    expect(sledRunnerProblems(runner)).toEqual([]);
    expect(runnerHeight(runner)).toBe(sledRunnerHeight(sled));
    const mesh = await buildSledRunner(runner);
    const at = (k: number) => Array.from(mesh.positions).filter((_, n) => n % 3 === k);
    const span = (k: number) => [Math.min(...at(k)), Math.max(...at(k))].map((v) => Math.round(v * 100) / 100);
    expect([span(0), span(1), span(2)]).toEqual([[0, 19], [0, 160], [0, 11.5]]);
    // Above its dado's 3 mm it is narrower by the fit, half each side.
    const high = Array.from(mesh.positions).filter((_, n) => n % 3 === 0 && mesh.positions[n + 2]! > 5);
    expect([Math.min(...high), Math.max(...high)].map((v) => Math.round(v * 100) / 100)).toEqual([0.1, 18.9]);
    // Without the slit and its hole there is more of it.
    const plain = await buildSledRunner({ ...runner, spread: false });
    expect(plain.volume - mesh.volume).toBeGreaterThan(1 * 50 * 11.5 * 0.9);
    expect(plain.volume).toBeLessThan(19 * 160 * 11.5);
    expect(sledRunnerProblems({ ...runner, fit: 2 })[0]).toMatch(/loose runner/);
    expect(sledRunnerProblems({ ...runner, hole: 12 })[0]).toMatch(/too big for a runner/);
    const item = jigItems(createStarterShopProfile()).find((i) => i.id === 'sled-runner')!;
    expect([item.made, item.untested, item.problems(item.defaults)]).toEqual(['print', true, []]);
    expect((await item.build(item.defaults))[0]!.print).toEqual(RUNNER_PRINT);
    expect(item.notes!(item.defaults)).toHaveLength(5);
    expect(item.notes!({ ...item.defaults, spread: 'no' })).toHaveLength(4);
  });

  it('may have a kerf strip: a recess in the upper face along the blade, between the fence and the rail, and strips to fit it', () => {
    const with_ = { ...sled, kerfStrip: { materialId: 'thin', thickness: 5.5 } };
    const k = sledLayout(with_, t).strip!;
    expect([k.x0, k.x1, k.y0, k.y1]).toEqual([260, 340, 46, 396]);
    // Its screws: 28 each side of the blade, 25 in from its ends and no more than 120 apart.
    expect(k.screws.map((p) => [p.x, p.y])).toEqual([[272, 71], [328, 71], [272, 171], [328, 171], [272, 271], [328, 271], [272, 371], [328, 371]]);
    expect(sledLayout(sled, t).strip).toBeUndefined();
    const [withStrip] = sledParts(with_, 'm', t);
    const onTop = withStrip!.features.filter((f) => f.face === 'B');
    // The recess and a pilot hole for each screw are in the other face; everything else stays in the underside.
    expect(onTop.map((f) => f.kind)).toEqual(['dado', ...Array(8).fill('hole')]);
    const recess = onTop[0] as { outline: { x: number; y: number }[]; depth: number };
    expect([Math.min(...recess.outline.map((p) => p.x)), Math.max(...recess.outline.map((p) => p.x)), recess.depth]).toEqual([260, 340, 5.5]);
    expect(withStrip!.features.filter((f) => f.face !== 'B')).toEqual(base!.features);
    expect(kerfStripSize(with_, t)).toEqual({ width: 79.6, length: 349.6 });
    const strips = kerfStripParts(with_, t, 3);
    expect(strips.map((p) => [p.name, p.materialId, p.size.width, p.size.height, p.size.thickness])).toEqual([1, 2, 3].map((n) => [`Kerf strip ${n}`, 'thin', 79.6, 349.6, 5.5]));
    // Its corners are clipped, and its holes are over the base's pilots: 28 each side of its middle.
    const cutout = strips[0]!.features[0] as { outline: unknown[] };
    expect(cutout.outline).toHaveLength(8);
    const holes = strips[0]!.features.flatMap((f) => (f.kind === 'hole' ? [f] : []));
    expect(holes.slice(0, 2).map((h) => [Math.round(h.center.x * 10) / 10, Math.round(h.center.y * 10) / 10, h.diameter, h.depth])).toEqual([[11.8, 24.8, KERF_STRIP.hole, 5.5], [67.8, 24.8, KERF_STRIP.hole, 5.5]]);
    expect(kerfStripParts(sled, t, 3)).toEqual([]);
    expect(sledProblems({ ...sled, kerfStrip: { materialId: 'thick', thickness: 12 } }, t)[0]).toMatch(/too thick for this base/);
    expect(sledProblems({ ...sled, toLeft: 40, kerfStrip: { materialId: 'thin', thickness: 5.5 } }, t)[0]).toMatch(/reach over a runner's dado/);
    expect(sledNotes(with_, t, (mm) => `${mm} mm`).join(' ')).toMatch(/The kerf strip: 79.6 mm by 349.6 mm, 5.5 mm thick.*second setup, turned over on pins/);
  });

  it('with a kerf strip its base is cut on both faces, turned over on pins, and the strips on a blank of their own', async () => {
    const shop = createStarterShopProfile();
    const item = jigItems(shop).find((i) => i.id === 'crosscut-sled')!;
    const values = { ...item.defaults, kerfStrip: 'yes' };
    expect(item.problems(values)).toEqual([]);
    expect((await item.build(values)).map((o) => o.name)).toEqual(['Sled base', 'Fence and far rail', 'Runners', 'Guard', 'Kerf strip']);
    const files = item.gcode!(values, 1, shop.activeMachineId);
    expect(files).toHaveLength(3);
    const parser = new (loadGCodeTools().GCodeParser)();
    for (const f of files) await parser.parseString(f.text!);
    expect(parser.events.filter((e) => e.kind === 'alarm')).toEqual([]);
    expect(files[0]!.text).toMatch(/Registration holes/);
    expect(files[0]!.text).toMatch(/Flip the sheet left to right onto the pins/);
    // The recess is cut first, from the upper face; the base is cut out from its underside, in the second setup.
    expect(files[0]!.text).not.toMatch(/cutout/);
    expect(files[1]!.text).toMatch(/Case: cutout/);
    expect(files[2]!.note).toMatch(/3 parts on a blank/);
  }, 120000);

  it('has a printed stop: a saddle over the fence, clamped by a bolt in a nut in its back leg', async () => {
    const stop: SledStop = { fenceThickness: 36, fenceHeight: 76, bolt: 6, nutFlats: 10, nutThickness: 5 };
    expect(sledStopProblems(stop)).toEqual([]);
    // The front leg's 8, the fence and 0.6 to slide, the back leg's 16; the fence's height and the bridge's 8.
    expect(sledStopSize(stop)).toEqual({ across: 60.6, along: 40, high: 84 });
    const mesh = await buildSledStop(stop);
    const at = (k: number) => Array.from(mesh.positions).filter((_, n) => n % 3 === k);
    const span = (k: number) => [Math.min(...at(k)), Math.max(...at(k))].map((v) => Math.round(v * 100) / 100);
    // On its side on the bed: across the fence, its height along the bed, and the fence's length up. The front leg stops 2 short of the base.
    expect([span(0), span(1), span(2)]).toEqual([[0, 60.6], [0, 82], [0, 40]]);
    // The front leg, the bridge and the back leg, less the bore and the nut's slot.
    const solid = 8 * 82 * 40 + 52.6 * 8 * 40 + 16 * 36 * 40;
    expect(mesh.volume).toBeLessThan(solid);
    expect(mesh.volume).toBeGreaterThan(solid - 2500);
    expect(sledStopProblems({ ...stop, fenceHeight: 40 })[0]).toMatch(/too low for this stop/);
    expect(sledStopProblems({ ...stop, nutFlats: 30 }).join(' ')).toMatch(/too wide for the stop/);
    const item = jigItems(createStarterShopProfile()).find((i) => i.id === 'sled-stop')!;
    expect([item.made, item.untested, item.problems(item.defaults)]).toEqual(['print', true, []]);
    expect((await item.build(item.defaults))[0]!.print).toEqual(SLED_STOP_PRINT);
  });

  it('is on the Jigs page: its picture, its notes, and G-code that parses with one change of bit', async () => {
    const shop = createStarterShopProfile();
    const item = jigItems(shop).find((i) => i.id === 'crosscut-sled')!;
    expect([item.group, item.made, item.untested, item.single, item.problems(item.defaults)]).toEqual(['Jigs', 'cnc', true, true, []]);
    const objects = await item.build(item.defaults);
    expect(objects.map((o) => o.name)).toEqual(['Sled base', 'Fence and far rail', 'Runners', 'Guard']);
    // The guard is a block behind the fence, centred on the blade: three layers of the stock deep.
    const guard = objects[3]!.mesh;
    const gs = (k: number) => Array.from(guard.positions).filter((_, n) => n % 3 === k);
    const stock = shop.materialCatalog.find((m) => m.id === item.defaults.materialId)!.measuredThickness.mm;
    expect([Math.min(...gs(0)), Math.max(...gs(0))].map((v) => Math.round(v * 10) / 10)).toEqual([254.8, 354.8]);
    expect(Math.max(...gs(1))).toBeCloseTo(10);
    expect(Math.min(...gs(1))).toBeCloseTo(10 - 3 * stock);
    expect((await item.build({ ...item.defaults, guard: 'no' })).map((o) => o.name)).toEqual(['Sled base', 'Fence and far rail', 'Runners']);
    expect(item.notes!(item.defaults).join(' ')).toMatch(/The guard: 3 pieces/);
    for (const o of objects) expect(o.mesh.volume).toBeGreaterThan(0);
    const notes = sledNotes(sled, t, (mm) => `${mm} mm`);
    expect(notes[0]).toMatch(/^The base is 600 mm across and 442 mm from front to back, and cuts work up to 350 mm wide\./);
    expect(notes.join(' ')).toMatch(/five-cut test/);
    const files = item.gcode!(item.defaults, 1, shop.activeMachineId);
    expect(files).toHaveLength(1);
    const text = files[0]!.text!;
    const parser = new (loadGCodeTools().GCodeParser)();
    await parser.parseString(text);
    expect(parser.events.filter((e) => e.kind === 'alarm')).toEqual([]);
    // The runners' pilot holes with the small bit, then everything else with the bit that cuts the base out.
    expect(text.match(/\(MSG, \d\/5 T\d [^)]*\)/g)!.map((m) => m.replace(/ - .*/, ''))).toEqual([
      '(MSG, 1/5 T1 Case: holes, 3.5 mm',
      '(MSG, 2/5 T2 Case: holes, 13 mm',
      '(MSG, 3/5 T2 Case: holes, 6.6 mm',
      '(MSG, 4/5 T2 Case: dados',
      '(MSG, 5/5 T2 Case: cutout',
    ]);
  }, 120000);
});
