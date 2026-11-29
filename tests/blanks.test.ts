// @vitest-environment node
import { arrangementOf } from './arrangement';
import { describe, expect, it } from 'vitest';
import { loadGCodeTools } from '@/gcode/gcodeTools';
import { buildJob } from '@/job/buildJob';
import { MDF_ID, PLYWOOD_1_2_ID, PLYWOOD_1_4_ID, PLYWOOD_3_4_ID } from '@/libraries';
import type { ConstructionStyle, Part, PlannedBlank, Project, Shop } from '@/model';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { createVanityProject } from '@/samples/vanity';
import { formatLength, len } from '@/units';
import { lowRiderJobShop, withBordersTaken } from './lowRider';

const frac = (mm: number) => formatLength(mm, { kind: 'fractionalInch', denominator: 32 });

function jobFor(style: ConstructionStyle, change?: (project: Project, shop: Shop) => void) {
  const shop = lowRiderJobShop();
  const project = createBaseCabinetProject(style);
  change?.(project, shop);
  const job = buildJob(withBordersTaken(project, shop), shop);
  const parts = new Map([...job.parts, ...job.cabinetParts].map((p) => [p.id, p]));
  return { job, parts, shop };
}

/** Where each part of a setup lies on its blank: the rectangle it takes up. */
function footprints(blank: PlannedBlank, setupIndex: number, parts: Map<string, Part>) {
  return blank.setups[setupIndex]!.placements.map((p) => {
    const part = parts.get(p.partId)!;
    const width = p.turned ? part.size.height : part.size.width;
    const height = p.turned ? part.size.width : part.size.height;
    return { id: p.partId, x0: p.origin.x, y0: p.origin.y, x1: p.origin.x + width, y1: p.origin.y + height };
  });
}

/** Every X and Y word of the moves between two lines of a file. */
function moves(gcode: string, from = 0, to = Infinity) {
  const points: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  gcode.split('\n').forEach((line, i) => {
    if (i < from || i >= to || !/^G[0123] /.test(line)) return;
    const mx = /X(-?[\d.]+)/.exec(line);
    const my = /Y(-?[\d.]+)/.exec(line);
    if (!mx && !my) return;
    if (mx) x = Number(mx[1]);
    if (my) y = Number(my[1]);
    points.push({ x, y });
  });
  return points;
}

describe('the frameless reference cabinet on its blanks', () => {
  const { job, parts } = jobFor('frameless');
  const { blanks, stock } = job.plan;

  it('groups the CNC parts by material: two MDF blanks, a sheet per side, one for the box walls', () => {
    expect(blanks.map((b) => [b.id, b.label, b.partIds.map((id) => parts.get(id)!.name)])).toEqual([
      ['blank-1', '3/4" MDF, 1 of 2', ['Left door', 'Drawer front']],
      ['blank-2', '3/4" MDF, 2 of 2', ['Right door']],
      ['blank-3', '3/4" Plywood, 1 of 2', ['Left side']],
      ['blank-4', '3/4" Plywood, 2 of 2', ['Right side']],
      ['blank-5', '1/2" Plywood', ['Box side, left', 'Box side, right', 'Box front', 'Box back']],
    ]);
    expect(blanks.map((b) => b.materialId)).toEqual([MDF_ID, MDF_ID, PLYWOOD_3_4_ID, PLYWOOD_3_4_ID, PLYWOOD_1_2_ID]);
    expect(blanks.map((b) => b.size.thickness)).toEqual([19, 19, len('23/32"').mm, len('23/32"').mm, len('15/32"').mm]);
  });

  it('nests only the parts cut out on the CNC, each once', () => {
    const onCnc = job.plan.parts.filter((p) => p.cutOut === 'cnc').map((p) => p.partId);
    expect(blanks.flatMap((b) => b.partIds).sort()).toEqual([...onCnc].sort());
    expect(onCnc).toHaveLength(9);
  });

  it('fixes the known gap: the 23-7/8" drawer front fits the 24" x 48" sheet, turned beside a door', () => {
    expect(job.plan.warnings.some((w) => ['stockTooSmall', 'outsideCuttingArea', 'blankTooSmall'].includes(w.code))).toBe(false);
    const [first] = blanks;
    // The 24" x 48" piece goes on whole (a saw cut short each way); the parts take its front 25-7/8".
    expect(first!.whole).toBe(true);
    expect([first!.size.width, first!.size.height].map(frac)).toEqual(['23-7/8"', '47-7/8"']);
    expect(frac(first!.minimum.height)).toBe('25-7/8"');
    const front = first!.setups[1]!;
    // MDF has no grain: the layout turns the drawer front on end, since less of the piece is used for it.
    expect(front.placements.map((p) => [p.partId, p.turned])).toEqual([
      ['doors-1/door-left', false],
      ['drawer-1/front', true],
    ]);
    // From the front-left corner: the drawer front at the border, the door beside it.
    expect(front.placements.find((p) => p.partId === 'drawer-1/front')!.origin.x).toBeCloseTo(20, 6);
  });

  it('keeps every blank within the stock and the machine', () => {
    const long = Math.max(stock.width, stock.height);
    const short = Math.min(stock.width, stock.height);
    for (const b of blanks) {
      expect(Math.max(b.size.width, b.size.height)).toBeLessThanOrEqual(long + 1e-6);
      expect(Math.min(b.size.width, b.size.height)).toBeLessThanOrEqual(short + 1e-6);
      expect(b.size.width).toBeLessThanOrEqual(len('34"').mm);
      // Each is the usual piece, whole: what the parts take of it is no more than its length.
      expect(b.whole).toBe(true);
      expect(b.minimum.width).toBe(b.size.width);
      expect(b.minimum.height).toBeLessThanOrEqual(b.size.height);
    }
  });

  it('lays the parts inside their blank, clear of each other, in every setup', () => {
    for (const b of blanks) {
      b.setups.forEach((setup, i) => {
        const rects = footprints(b, i, parts);
        expect(rects.map((r) => r.id)).toEqual(b.partIds);
        for (const r of rects) {
          expect(r.x0).toBeGreaterThanOrEqual(10 - 1e-6);
          expect(r.y0).toBeGreaterThanOrEqual(10 - 1e-6);
          expect(r.x1).toBeLessThanOrEqual(b.size.width - 10 + 1e-6);
          expect(r.y1).toBeLessThanOrEqual(b.size.height - 10 + 1e-6);
        }
        for (const a of rects) {
          for (const c of rects) {
            if (a === c) continue;
            const apart = a.x1 <= c.x0 + 1e-6 || c.x1 <= a.x0 + 1e-6 || a.y1 <= c.y0 + 1e-6 || c.y1 <= a.y0 + 1e-6;
            expect(apart, `${a.id} and ${c.id} on ${b.id}, setup ${setup.index}`).toBe(true);
          }
        }
      });
    }
  });

  it('runs every grained part with the sheet: the blank lies along the sheet, the box walls are turned to match', () => {
    for (const b of blanks.slice(0, 2)) expect(b.grainAxis).toBeUndefined();
    for (const b of blanks.slice(2)) {
      expect(b.grainAxis).toBe('y');
      // Grain along Y: the blank's depth comes off the sheet's length, its width off the sheet's width.
      expect(b.size.width).toBeLessThanOrEqual(Math.min(stock.width, stock.height) + 1e-6);
      for (const p of b.setups[0]!.placements) {
        const part = parts.get(p.partId)!;
        expect(part.grain).toBeDefined();
        // On the blank the part's grain runs along Y: a part with grain across its width is turned, one with grain up its height is not.
        expect(p.turned, part.name).toBe(part.grain === 'width');
      }
    }
    expect(blanks[2]!.setups[0]!.placements[0]).toMatchObject({ partId: 'cabinet-1/side-left', turned: false });
    expect(blanks[4]!.setups[0]!.placements.every((p) => p.turned)).toBe(true);
  });

  it('gives each blank its own setups and flip: the fronts flip on pins, the case parts are laid out only', () => {
    expect(blanks.map((b) => b.setups.map((s) => s.faceUp).join(''))).toEqual(['BA', 'BA', 'A', 'A', 'A']);
    expect(blanks[0]!.setups[0]!.operationKeys).toEqual(['doors:hingeCup', 'job:pinHole']);
    expect(blanks[0]!.setups[1]!.operationKeys).toEqual([
      'doors:pocketClear',
      'drawerFronts:pocketClear',
      'doors:vBevel@60',
      'drawerFronts:vBevel@60',
      'doors:cutout',
      'drawerFronts:cutout',
    ]);
    // The right door is alone on blank 2: nothing of the drawer's there.
    expect(blanks[1]!.setups[1]!.operationKeys).toEqual(['doors:pocketClear', 'doors:vBevel@60', 'doors:cutout']);
    for (const b of blanks.slice(0, 2)) {
      expect(b.setups[0]!.pinHoles).toHaveLength(2);
      for (const pin of b.setups[0]!.pinHoles) expect(pin.x).toBeCloseTo(b.size.width / 2, 6);
    }
    // The case and box parts are worked on their inside faces only: one setup, no pins.
    for (const b of blanks.slice(2)) {
      expect(b.setups).toHaveLength(1);
      expect(b.setups[0]).toMatchObject({ faceUp: 'A', pinHoles: [], flipBefore: 'none' });
    }
    expect(blanks[2]!.setups[0]!.operationKeys).toEqual(['case:holes:shelf-pin@5', 'case:holes:hinge-plate@5', 'case:rabbet', 'case:cutout']);
    expect(blanks[4]!.setups[0]!.operationKeys).toEqual([
      'boxes:holes:front-screw@4.76',
      'boxes:groove',
      'boxes:rabbet',
      'boxes:cutout',
    ]);
  });

  it('writes a file per blank and setup that has something to cut, named by blank', () => {
    expect(job.files.map((f) => f.name)).toEqual([
      'base-cabinet-blank-1-setup-1-back.gcode',
      'base-cabinet-blank-1-setup-2-front.gcode',
      'base-cabinet-blank-2-setup-1-back.gcode',
      'base-cabinet-blank-2-setup-2-front.gcode',
      'base-cabinet-blank-3.gcode',
      'base-cabinet-blank-4.gcode',
      'base-cabinet-blank-5.gcode',
    ]);
    expect(job.programs.map((p) => [p.blank.id, p.setup.index, p.materialId])).toEqual([
      ['blank-1', 1, MDF_ID],
      ['blank-1', 2, MDF_ID],
      ['blank-2', 1, MDF_ID],
      ['blank-2', 2, MDF_ID],
      ['blank-3', 1, PLYWOOD_3_4_ID],
      ['blank-4', 1, PLYWOOD_3_4_ID],
      ['blank-5', 1, PLYWOOD_1_2_ID],
    ]);
    expect(job.files[0]!.text).toContain('Blank 1 of 5, setup 1 of 2: back face up');
    expect(job.files[1]!.text).toContain('M0 (MSG, Router OFF. Blank 1 of 5 done.)');
    const n = (v: number) => Number(v.toFixed(3));
    expect(job.files[2]!.text).toContain(`(Stock: XMIN=0 XMAX=${n(blanks[1]!.size.width)} YMIN=0 YMAX=${n(blanks[1]!.size.height)} ZMIN=-19 ZMAX=0)`);
  });

  it('keeps every file within its blank, the post rules and the parser', async () => {
    for (const [i, file] of job.files.entries()) {
      const blank = blanks.find((b) => b.id === job.programs[i]!.blank.id)!;
      expect(file.text).not.toMatch(/^M[35]\b/m);
      for (const line of file.text.split('\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(127);
      for (const p of moves(file.text)) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(blank.size.width);
        expect(p.y).toBeLessThanOrEqual(blank.size.height);
      }
      const parser = new (loadGCodeTools().GCodeParser)();
      await parser.parseString(file.text);
      expect(parser.events.filter((e) => e.kind === 'alarm')).toEqual([]);
    }
  });

  it('cuts each part where it lies: the hinge cups inside the door, the pocket inside the turned drawer front, the cutout round both', () => {
    const [first] = blanks;
    const lines = (text: string) => text.split('\n');
    const section = (text: string, label: string) => {
      const all = lines(text);
      const from = all.findIndex((l) => l.includes(`(MSG, `) && l.includes(label));
      const next = all.findIndex((l, i) => i > from && /\(MSG, \d+\/\d+ /.test(l));
      return moves(text, from + 1, next < 0 ? Infinity : next);
    };

    // Back up: the door is mirrored left to right; its cups are bored inside it.
    const back = footprints(first!, 0, parts).find((r) => r.id === 'doors-1/door-left')!;
    const cups = section(job.files[0]!.text, 'hinge cups');
    expect(cups.length).toBeGreaterThan(10);
    for (const p of cups.slice(1)) {
      expect(p.x).toBeGreaterThan(back.x0);
      expect(p.x).toBeLessThan(back.x1);
      expect(p.y).toBeGreaterThan(back.y0);
      expect(p.y).toBeLessThan(back.y1);
    }
    // A door's cups are along its hinge edge, top and bottom: spread along Y, as it lies.
    const ys = cups.slice(1).map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(400);

    // Front up: the turned drawer front's panel pocket is cleared inside it, along its length as it lies.
    const turnedFront = footprints(first!, 1, parts).find((r) => r.id === 'drawer-1/front')!;
    expect(turnedFront.y1 - turnedFront.y0).toBeGreaterThan(turnedFront.x1 - turnedFront.x0);
    // (Up to the bit change after it, which goes to the probe spot.)
    const frontUp = lines(job.files[1]!.text);
    const pocketFrom = frontUp.findIndex((l) => l.includes('(MSG, ') && l.includes('Drawer: panel pocket'));
    const pocketTo = frontUp.findIndex((l, i) => i > pocketFrom && (l.startsWith('G4 P0') || /\(MSG, \d+\/\d+ /.test(l)));
    const pocket = moves(job.files[1]!.text, pocketFrom + 1, pocketTo < 0 ? Infinity : pocketTo);
    expect(pocket.length).toBeGreaterThan(10);
    for (const p of pocket.slice(2)) {
      expect(p.x).toBeGreaterThan(turnedFront.x0);
      expect(p.x).toBeLessThan(turnedFront.x1);
      expect(p.y).toBeGreaterThan(turnedFront.y0);
      expect(p.y).toBeLessThan(turnedFront.y1);
    }
    const pocketYs = pocket.slice(2).map((p) => p.y);
    expect(Math.max(...pocketYs) - Math.min(...pocketYs)).toBeGreaterThan(400);

    // Front up: both cutouts together reach the bit's radius (and the finishing allowance) outside the parts.
    const rects = footprints(first!, 1, parts);
    const cut = section(job.files[1]!.text, 'Doors: cutout').concat(section(job.files[1]!.text, 'Drawer: cutout'));
    const reach = (pick: (p: { x: number; y: number }) => number) => [Math.min(...cut.slice(2).map(pick)), Math.max(...cut.slice(2).map(pick))];
    const [minX, maxX] = reach((p) => p.x);
    const [minY, maxY] = reach((p) => p.y);
    expect(minX).toBeLessThan(Math.min(...rects.map((r) => r.x0)) - 3);
    expect(minX).toBeGreaterThan(Math.min(...rects.map((r) => r.x0)) - 5);
    expect(maxX).toBeGreaterThan(Math.max(...rects.map((r) => r.x1)) + 3);
    expect(maxX).toBeLessThan(Math.max(...rects.map((r) => r.x1)) + 5);
    expect(minY).toBeGreaterThan(Math.min(...rects.map((r) => r.y0)) - 5);
    expect(maxY).toBeLessThan(Math.max(...rects.map((r) => r.y1)) + 5);
  });

  it('counts machine time and bit changes over all the blanks', () => {
    // Three on each MDF blank, and one on each of the others: the 1/8" bit for the holes and the groove, then the 1/4".
    expect(job.plan.summary.toolChanges).toBe(9);
    expect(job.plan.summary.machineSeconds).toBeGreaterThan(0);
    // A side is too wide for the 24" piece with the machine's 20 mm border: the two plywood blanks have the 17 mm that was offered.
    expect(job.plan.blanks.map((b) => b.edgeMargin)).toEqual([20, 20, 17, 17, 20]);
  });
});

describe('the face frame reference cabinet on its blanks', () => {
  it('keeps the three fronts on one blank, as before, and adds the sides and the box walls', () => {
    const { job } = jobFor('faceFrame');
    expect(job.plan.blanks.map((b) => [b.label, b.partIds.length])).toEqual([
      ['3/4" MDF', 3],
      ['3/4" Plywood, 1 of 2', 1],
      ['3/4" Plywood, 2 of 2', 1],
      ['1/2" Plywood', 4],
    ]);
    // On the 24" piece, whole: the two doors turned, one behind the other, and the drawer front behind them.
    expect(arrangementOf(job.plan.blanks[0]!)).toBe('column');
    expect(job.files).toHaveLength(5);
  });

  it('nests the parts CNC-assisted pocket holes bring onto the CNC, turned so their grain runs with the sheet', () => {
    const { job, parts } = jobFor('faceFrame', (project) => {
      project.plan.pocketHoles = 'cncAssisted';
    });
    const third = job.plan.blanks.find((b) => b.label === '3/4" Plywood, 3 of 3')!;
    expect(third.partIds.map((id) => parts.get(id)!.name)).toEqual(['Bottom', 'Front stretcher', 'Back stretcher']);
    expect(third.grainAxis).toBe('y');
    expect(third.setups[0]!.placements.every((p) => p.turned)).toBe(true);
    expect(third.size.height).toBeLessThanOrEqual(job.plan.stock.height);
  });

  it('puts a plain rectangle the user moves to the CNC on a blank', () => {
    const { job } = jobFor('faceFrame', (project) => {
      project.plan.parts = { 'cabinet-1/back': { cutOut: 'cnc' } };
    });
    const back = job.plan.blanks.find((b) => b.materialId === PLYWOOD_1_4_ID)!;
    expect(back).toMatchObject({ label: '1/4" Plywood', partIds: ['cabinet-1/back'], grainAxis: 'y' });
    expect(back.setups[0]!.placements[0]!.turned).toBe(false);
  });
});

describe('one blank or several', () => {
  it("uses a piece of the user's own for the blank it is given to, whole", () => {
    // The second piece of 3/4" plywood is the user's; every other blank is the usual piece.
    const own = createVanityProject();
    own.plan.pieces = { 'all|mdf-3-4': [{ size: { width: len('28"'), height: len('30"') } }] };
    const one = buildJob(own, lowRiderJobShop()).plan.blanks;
    expect(one).toHaveLength(1);
    expect([one[0]!.size.width, one[0]!.size.height].map(frac)).toEqual(['28"', '30"']);

    const { job } = jobFor('frameless', (project) => {
      project.plan.pieces = { 'all|plywood-3-4': [{}, { size: { width: len('28"'), height: len('40"') } }] };
    });
    const plywood = job.plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID);
    expect(plywood.map((b) => b.piece)).toEqual([
      { key: 'all|plywood-3-4', index: 0, own: false },
      { key: 'all|plywood-3-4', index: 1, own: true },
    ]);
    expect([plywood[1]!.size.width, plywood[1]!.size.height].map(frac)).toEqual(['28"', '40"']);
    for (const b of job.plan.blanks.filter((x) => !x.piece.own)) expect([b.size.width, b.size.height].map(frac)).toEqual(['23-7/8"', '47-7/8"']);
  });

  it('does not turn a part across the grain to make it fit: it gets a blank that says the stock is too small', () => {
    // A sheet too short for a 34-1/2" side, though it would fit turned.
    const { job } = jobFor('frameless', (project) => {
      project.plan.blank.stock = { width: len('40"'), height: len('30"') };
    });
    const side = job.plan.blanks.find((b) => b.partIds.includes('cabinet-1/side-left'))!;
    // The sheet's grain runs along its 40": the side lies along it, which this machine has no room for across X.
    expect(side.partIds).toEqual(['cabinet-1/side-left']);
    expect(side.setups[0]!.placements[0]!.turned).toBe(side.grainAxis === 'x');
    for (const b of job.plan.blanks.filter((x) => x.grainAxis)) {
      for (const p of b.setups[0]!.placements) {
        const part = [...job.parts, ...job.cabinetParts].find((x) => x.id === p.partId)!;
        expect(p.turned).toBe(b.grainAxis === 'y' ? part.grain === 'width' : part.grain === 'height');
      }
    }
  });
});

describe('plywood settings for the bits', () => {
  it('starts every bit on a copy of its MDF settings for each plywood, marked tune me', () => {
    for (const tool of lowRiderJobShop().tools) {
      for (const id of [PLYWOOD_3_4_ID, PLYWOOD_1_2_ID, PLYWOOD_1_4_ID]) expect(tool.settings[id]).toEqual(tool.settings[MDF_ID]);
      expect(tool.settings[PLYWOOD_3_4_ID]).not.toBe(tool.settings[MDF_ID]);
      expect(tool.tuneMe).toContain('settings');
    }
  });
});
