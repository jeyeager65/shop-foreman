// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { drawingDxf, drawingFile, drawingSvg, jobDrawings, layerName } from '@/job/blankDrawing';
import { buildJob } from '@/job/buildJob';
import { activeMachine } from '@/plan';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { clampedVanity, lowRiderJobShop } from './lowRider';

const shop = lowRiderJobShop();
const machine = activeMachine(shop);

describe("a setup as a drawing for another CAM program: the vanity's doors", () => {
  const job = buildJob(clampedVanity(), shop);
  const [back, front] = jobDrawings(job, machine);

  it('is one drawing a setup, named as its G-code file, the size of its blank', () => {
    expect([back!.name, front!.name]).toEqual(['vanity-setup-1-back', 'vanity-setup-2-front']);
    expect([back!.size.width, back!.size.height, back!.size.thickness].map((v) => Number(v.toFixed(3)))).toEqual([606.425, 1216.025, 19]);
    expect(front!.labels.map((l) => l.text)).toEqual(['Left door', 'Right door']);
  });

  it('has a layer for each kind of cut at each depth, with the shapes as designed', () => {
    // Back face up: the hinge cups and the two holes for the flip pins.
    expect(back!.layers.map((l) => [l.kind, l.depth, l.through, l.shapes.length])).toEqual([
      ['drill', 13, false, 4],
      // The pins' holes go through the stock and 6 mm into the spoilboard.
      ['drill', 25, true, 2],
    ]);
    expect(back!.layers[1]!.shapes).toEqual(job.plan.blanks[0]!.setups[0]!.pinHoles.map((p) => ({ circle: p, diameter: 6.45 })));
    // Front face up: each door's panel pocket, its bevel on the line, and its outline, cut through.
    expect(front!.layers.map((l) => [l.kind, l.through, l.shapes.length])).toEqual([
      ['pocket', false, 2],
      ['engrave', false, 2],
      ['outside', true, 2],
    ]);
    const [left] = front!.layers.at(-1)!.shapes;
    const at = job.plan.blanks[0]!.setups[1]!.placements[0]!.origin;
    expect('polygon' in left! && left.polygon[0]).toEqual({ x: at.x, y: at.y });
  });

  it('lies as the setup does: the back-up setup is the front-up one mirrored across the blank', () => {
    const cups = back!.layers[0]!.shapes.flatMap((s) => ('circle' in s ? [s.circle.x] : []));
    const doors = front!.layers.at(-1)!.shapes.flatMap((s) => ('polygon' in s ? [s.polygon] : []));
    // A cup is within a door as it lies mirrored: between the blank's width less the door's far and near edges.
    const spans = doors.map((d) => [606.425 - Math.max(...d.map((p) => p.x)), 606.425 - Math.min(...d.map((p) => p.x))]);
    for (const x of cups) expect(spans.some(([lo, hi]) => x > lo! && x < hi!)).toBe(true);
  });

  it('names its layers in words, or as Estlcam reads them: no tool, a through cut the stock and a little more', () => {
    const outside = front!.layers.at(-1)!;
    expect(layerName(outside, 'plain', 0.5)).toBe('Outside cut 19mm through');
    expect(layerName(outside, 'estlcam', 0.5)).toBe('Part;;19.5');
    expect(front!.layers.map((l) => layerName(l, 'estlcam', 0.5))).toEqual(['Pocket;;6.35', 'Engraving;;6.35', 'Part;;19.5']);
    expect(back!.layers.map((l) => layerName(l, 'estlcam', 0.5, 19))).toEqual(['Drill;;13', 'Drill;;25']);
    expect(layerName(back!.layers[1]!, 'plain', 0.5, 19)).toBe('Drill 25mm into the spoilboard');
  });

  it('writes an SVG in mm with a named group a layer, its Y up the page', () => {
    const svg = drawingSvg(front!);
    expect(svg).toContain('width="606.425mm" height="1216.025mm" viewBox="0 0 606.425 1216.025"');
    expect(svg).toContain('inkscape:label="Outside cut 19mm through"');
    expect(svg).toContain('data-kind="pocket" data-depth-mm="6.35"');
    expect(svg.match(/<polygon /g)).toHaveLength(6);
    expect(drawingSvg(back!).match(/<circle /g)).toHaveLength(6);
    // A point at the blank's front (y 0) is at the bottom of the page.
    const at = job.plan.blanks[0]!.setups[1]!.placements[0]!.origin;
    expect(svg).toContain(`${at.x},${Number((1216.025 - at.y).toFixed(3))}`);
  });

  it('writes a DXF a CAM program reads: a layer table, closed polylines and circles on their layers', () => {
    const dxf = drawingDxf(front!, 'estlcam', 0.5).split('\n');
    const pairs = (code: string, value: string) => dxf.filter((line, i) => line === value && dxf[i - 1] === code).length;
    expect(dxf.slice(0, 4)).toEqual(['0', 'SECTION', '2', 'HEADER']);
    expect(dxf.at(-2)).toBe('EOF');
    // In the layer table and on its two polylines (with their vertices and ends).
    expect(pairs('2', 'Part;;19.5')).toBe(1);
    expect(dxf.filter((line, i) => line === 'POLYLINE' && dxf[i + 2] === 'Part;;19.5')).toHaveLength(2);
    // Every polyline is closed here, and has as many points as its shape.
    expect(dxf.filter((line) => line === 'POLYLINE')).toHaveLength(7);
    expect(dxf.filter((line) => line === 'SEQEND')).toHaveLength(7);
    // A drill layer has circles only, as Estlcam asks.
    const drill = drawingDxf(back!, 'estlcam', 0.5).split('\n');
    expect(drill.filter((line, i) => line === 'CIRCLE' && drill[i + 2]!.startsWith('Drill;;'))).toHaveLength(6);
    expect(drill.filter((line, i) => line === 'POLYLINE' && drill[i + 2]!.startsWith('Drill;;'))).toHaveLength(0);
    // The plain one says what each layer is in words.
    expect(drawingDxf(front!, 'plain')).toContain('Outside cut 19mm through');
  });

  it('is offered as three files', () => {
    expect((['svg', 'dxf', 'estlcam'] as const).map((f) => drawingFile(front!, f, machine).name)).toEqual(['vanity-setup-2-front.svg', 'vanity-setup-2-front.dxf', 'vanity-setup-2-front-estlcam.dxf']);
  });
});

describe('a cabinet\'s setups as drawings', () => {
  const job = buildJob(createBaseCabinetProject('frameless'), shop);
  const drawings = jobDrawings(job, machine);

  it('draws every setup that has a file, and keeps every shape on its blank', () => {
    expect(drawings.map((d) => `${d.name}.gcode`)).toEqual(job.files.map((f) => f.name));
    for (const d of drawings) {
      expect(d.layers.length).toBeGreaterThan(0);
      for (const layer of d.layers) {
        for (const s of layer.shapes) {
          const points = 'circle' in s ? [s.circle] : 'polygon' in s ? s.polygon : s.line;
          for (const p of points) {
            // A rabbet or a groove may run out past its part's edge, never off the blank.
            expect(p.x).toBeGreaterThanOrEqual(-1e-6);
            expect(p.x).toBeLessThanOrEqual(d.size.width + 1e-6);
            expect(p.y).toBeGreaterThanOrEqual(-1e-6);
            expect(p.y).toBeLessThanOrEqual(d.size.height + 1e-6);
          }
        }
      }
    }
  });

  it('has a side\'s holes as drill layers, its rabbet as a pocket, and its outline with the toe-kick notch', () => {
    const side = drawings.find((d) => d.labels.some((l) => l.text === 'Left side'))!;
    expect(side.layers.map((l) => l.kind)).toEqual(expect.arrayContaining(['drill', 'pocket', 'outside']));
    const outline = side.layers.find((l) => l.kind === 'outside')!.shapes[0]!;
    expect('polygon' in outline && outline.polygon.length).toBeGreaterThan(4);
  });
});
