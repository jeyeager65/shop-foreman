// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildJob } from '@/job/buildJob';
import { createStarterShop } from '@/libraries';
import { activeMachine } from '@/plan';
import { PACK_ORDERS, type PackItem, pack } from '@/plan/pack';
import { createShopReferenceProject } from '@/samples/cabinet';

const item = (id: string, width: number, height: number, turns = false): PackItem => ({ id, width, height, turns });
/** How far apart two rectangles are: the bigger of their gaps along X and along Y (negative when they overlap). */
const apart = (a: { x0: number; y0: number; x1: number; y1: number }, b: typeof a) => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);

describe('packing rectangles on a piece', () => {
  const space = { width: 600, border: 20, spacing: 20, keepOut: [] };

  it('starts at the front-left corner and fills across before it goes back', () => {
    const packed = pack([item('a', 200, 300), item('b', 200, 300), item('c', 200, 300)], space)!;
    expect(packed.at.get('a')).toEqual({ x: 20, y: 20 });
    expect(packed.at.get('b')).toEqual({ x: 240, y: 20 });
    // The third does not fit across: it goes behind the first, against the left border.
    expect(packed.at.get('c')).toEqual({ x: 20, y: 340 });
    expect([packed.right, packed.top]).toEqual([440, 640]);
  });

  it('puts short parts behind short parts, not in a row as deep as the tallest', () => {
    // Two tall sides and six strips: in rows wrapped in this order the strips would each take a row 500 deep.
    const parts = [item('side-1', 250, 500), item('strip-1', 250, 60), item('strip-2', 250, 60), item('side-2', 250, 500), item('strip-3', 250, 60), item('strip-4', 250, 60), item('strip-5', 250, 60), item('strip-6', 250, 60)];
    const tops = PACK_ORDERS.map((order) => pack(parts, space, order)!.top);
    // The two sides side by side, the strips two across behind them: 500 and three rows of 60.
    expect(Math.min(...tops)).toBe(20 + 500 + 3 * (20 + 60));
  });

  it('keeps the spacing between parts, the border at the front and sides, and off what is kept clear', () => {
    const keepOut = [{ x0: 0, y0: 0, x1: 32, y1: 32 }, { x0: 280, y0: 0, x1: 320, y1: 35 }];
    const parts = Array.from({ length: 12 }, (_, i) => item(`p${i}`, 60 + 37 * (i % 4), 80 + 53 * (i % 5)));
    for (const order of PACK_ORDERS) {
      const packed = pack(parts, { ...space, keepOut }, order)!;
      const rects = [...packed.rects.values()];
      expect(rects).toHaveLength(12);
      for (const r of rects) {
        expect(r.x0).toBeGreaterThanOrEqual(20 - 1e-6);
        expect(r.y0).toBeGreaterThanOrEqual(20 - 1e-6);
        expect(r.x1).toBeLessThanOrEqual(580 + 1e-6);
        for (const k of keepOut) expect(apart(r, k)).toBeGreaterThanOrEqual(-1e-6);
      }
      rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(apart(a, b)).toBeGreaterThanOrEqual(20 - 1e-6)));
    }
  });

  it('goes behind what is kept clear, not round it', () => {
    // The probe's corner reaches 12 past the border: the part lies 12 further back, still against the left border.
    const packed = pack([item('a', 200, 300)], { ...space, keepOut: [{ x0: 0, y0: 0, x1: 32, y1: 32 }] })!;
    expect(packed.at.get('a')).toEqual({ x: 20, y: 32 });
  });

  it('turns a part only where it may, and only when it ends lower for it', () => {
    const parts = [item('long', 100, 500, true), item('fixed', 100, 500)];
    const packed = pack(parts, space, 'height', 'lowest')!;
    expect([...packed.turned]).toEqual(['long']);
    expect(pack(parts, space, 'height', 'asIs')!.turned.size).toBe(0);
  });

  it('says so when a part is wider than the piece', () => {
    expect(pack([item('wide', 700, 100)], space)).toBeNull();
    expect(pack([item('wide', 700, 100, true)], space, 'height', 'lowest')).not.toBeNull();
  });
});

describe("a job's blanks, packed", () => {
  const shop = createStarterShop();
  const machine = activeMachine(shop);
  const job = buildJob(createShopReferenceProject(), shop);
  const sizes = new Map([...job.parts, ...job.cabinetParts].map((p) => [p.id, p.size]));

  it('has every part on its blank inside the border, the spacing between any two, from the front-left corner', () => {
    expect(job.plan.blanks.length).toBeGreaterThan(3);
    for (const blank of job.plan.blanks) {
      const rects = blank.setups.at(-1)!.placements.map((p) => {
        const size = sizes.get(p.partId)!;
        const [w, h] = p.turned ? [size.height, size.width] : [size.width, size.height];
        return { x0: p.origin.x, y0: p.origin.y, x1: p.origin.x + w, y1: p.origin.y + h };
      });
      for (const r of rects) {
        expect(r.x0).toBeGreaterThanOrEqual(blank.edgeMargin - 1e-6);
        expect(r.y0).toBeGreaterThanOrEqual(blank.edgeMargin - 1e-6);
        expect(r.x1).toBeLessThanOrEqual(blank.size.width - blank.edgeMargin + 1e-6);
        expect(r.y1).toBeLessThanOrEqual(blank.size.height - blank.edgeMargin + 1e-6);
      }
      rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(apart(a, b)).toBeGreaterThanOrEqual(machine.nesting.partSpacing - 1e-6)));
      // Flush: some part is against the left border. A blank cut to size is no wider than its parts need; a piece
      // that goes on whole has what is left behind its parts, and they take no more of its length than it has.
      expect(Math.min(...rects.map((r) => r.x0))).toBeCloseTo(blank.edgeMargin, 6);
      if (!blank.whole) expect(blank.size.width - Math.max(...rects.map((r) => r.x1))).toBeLessThan(blank.edgeMargin + 3.2);
      else expect(Math.max(...rects.map((r) => r.y1)) + blank.edgeMargin).toBeLessThanOrEqual(blank.minimum.height + 1e-6);
    }
  });
});

describe('the probe spot', () => {
  /** Every cutting move of a file (the bit below the top of the stock), as segments. */
  function cuts(gcode: string) {
    const segments: { x0: number; y0: number; x1: number; y1: number }[] = [];
    let [x, y, z] = [0, 0, 10];
    for (const line of gcode.split('\n')) {
      if (!/^G[0123] /.test(line)) continue;
      const word = (letter: string, now: number) => {
        const found = new RegExp(`${letter}(-?[\d.]+)`).exec(line);
        return found ? Number(found[1]) : now;
      };
      const [nx, ny, nz] = [word('X', x), word('Y', y), word('Z', z)];
      // Not the probe's own touch, which is a G38.
      if (Math.min(z, nz) < 0) segments.push({ x0: x, y0: y, x1: nx, y1: ny });
      [x, y, z] = [nx, ny, nz];
    }
    return segments;
  }

  it('is on uncut surface all through each setup, on the waste or on a part: no cut comes within a bit of its square', () => {
    const shop = createStarterShop();
    const machine = activeMachine(shop);
    const half = machine.probe.clearSquare / 2;
    let onParts = 0;
    for (const project of [createShopReferenceProject()]) {
      const job = buildJob(project, shop);
      expect(job.plan.warnings.filter((w) => w.code === 'blankTooSmall')).toEqual([]);
      expect(job.programs.length).toBe(job.files.length);
      job.programs.forEach((program, i) => {
        const at = program.setup.probeSpot.at;
        // Its square, and no nearer to it than the radius of a 1/4" bit.
        const [x0, y0, x1, y1] = [at.x - half - 3.2, at.y - half - 3.2, at.x + half + 3.2, at.y + half + 3.2];
        if (at.x > machine.probe.edgeInset + half + 1) onParts++;
        for (const s of cuts(job.files[i]!.text)) {
          const steps = Math.max(1, Math.ceil(Math.hypot(s.x1 - s.x0, s.y1 - s.y0) / 2));
          for (let n = 0; n <= steps; n++) {
            const [px, py] = [s.x0 + ((s.x1 - s.x0) * n) / steps, s.y0 + ((s.y1 - s.y0) * n) / steps];
            if (px > x0 && px < x1 && py > y0 && py < y1) throw new Error(`${job.files[i]!.name}: a cut at ${px.toFixed(1)}, ${py.toFixed(1)} crosses the probe spot at ${at.x}, ${at.y}`);
          }
        }
      });
    }
    // Most blanks have a part by their front-left corner with room for the plate.
    expect(onParts).toBeGreaterThan(0);
  });
});
