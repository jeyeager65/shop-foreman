// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { baseId } from '@/design/tags';
import { buildJob, jobBorderOffers } from '@/job/buildJob';
import { PLYWOOD_3_4_ID, createStarterShop } from '@/libraries';
import type { PlanChoices, Project } from '@/model';
import { LEAST_BORDER, pieceChoice, pieceKey, removePiece, setPiece, takeBorderOffer } from '@/plan';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { createVanityProject } from '@/samples/vanity';
import { len } from '@/units';
import { lowRiderJobShop } from './lowRider';

const PLYWOOD = `all|${PLYWOOD_3_4_ID}`;
const size = (width: string, height: string) => ({ width: len(width), height: len(height) });

/** The frameless reference cabinet on the starter shop's big machine, with these pieces for its 3/4" plywood (its two sides). */
function sides(pieces: NonNullable<PlanChoices['pieces']>[string], change?: (project: Project) => void) {
  const shop = createStarterShop();
  const project = createBaseCabinetProject('frameless');
  project.plan.pieces = { [PLYWOOD]: pieces };
  change?.(project);
  const job = buildJob(project, shop);
  const parts = new Map([...job.parts, ...job.cabinetParts].map((p) => [p.id, p]));
  const blanks = job.plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID);
  return { job, parts, blanks, project };
}

describe("a piece of the user's own", () => {
  it('is the blank, whole, with the parts packed from its front-left corner and the rest left behind them', () => {
    const { blanks, parts } = sides([{ size: size('30"', '80"') }]);
    expect(blanks).toHaveLength(1);
    const [blank] = blanks;
    expect(blank!.piece).toEqual({ key: PLYWOOD, index: 0, own: true });
    expect([blank!.size.width, blank!.size.height]).toEqual([len('30"').mm, len('80"').mm]);
    // The two sides, 34-1/2" long, one behind the other: what they take of the piece's length.
    expect(blank!.partIds.map((id) => parts.get(id)!.name)).toEqual(['Left side', 'Right side']);
    expect(blank!.minimum.width).toBe(blank!.size.width);
    expect(blank!.minimum.height).toBeGreaterThan(2 * len('34-1/2"').mm);
    expect(blank!.minimum.height).toBeLessThan(len('72"').mm);
    const placed = blank!.setups.at(-1)!.placements;
    expect(Math.min(...placed.map((p) => p.origin.x))).toBeCloseTo(20, 6);
    // The front-left corner is kept for the probe plate, which a side's rabbet leaves no room for: the first lies just behind it.
    expect(Math.min(...placed.map((p) => p.origin.y))).toBeCloseTo(32, 6);
  });

  it('says which way its grain runs, and the parts lie with it: along its longer side unless said', () => {
    // Front to back: a side lies as designed, its grain up its height.
    const along = sides([{ size: size('30"', '80"') }]).blanks[0]!;
    expect(along.grainAxis).toBe('y');
    expect(along.setups[0]!.placements.every((p) => !p.turned)).toBe(true);
    // The same piece cut across a sheet, its grain along its 40": the sides are turned to lie along it.
    const across = sides([{ size: size('40"', '80"'), grain: 'x' }]).blanks[0]!;
    expect(across.grainAxis).toBe('x');
    expect(across.setups[0]!.placements.every((p) => p.turned)).toBe(true);
    // A piece wider than it is long has its grain across the machine to start with.
    expect(sides([{ size: size('46"', '40"') }]).blanks[0]!.grainAxis).toBe('x');
  });

  it('is passed over when its grain leaves no part room: a 34-1/2" side does not lie along the 30" of a piece cut across', () => {
    const { blanks, job } = sides([{ size: size('30"', '80"'), grain: 'x' }]);
    expect(job.plan.unusedPieces).toEqual([{ key: PLYWOOD, index: 0, label: '3/4" Plywood' }]);
    expect(blanks.every((b) => !b.piece.own)).toBe(true);
    expect(job.plan.warnings.filter((w) => w.code === 'pieceUnused')).toHaveLength(1);
  });

  it('takes a part across its grain when the user says that part may lie either way', () => {
    const { blanks, parts, job } = sides([{ size: size('30"', '80"'), grain: 'x' }], (project) => {
      const probe = buildJob(project, createStarterShop());
      const ids = probe.cabinetParts.filter((p) => p.name === 'Left side' || p.name === 'Right side').map((p) => baseId(p.id));
      project.plan.parts = Object.fromEntries(ids.map((id) => [id, { anyGrain: true }]));
    });
    expect(job.plan.unusedPieces).toEqual([]);
    expect(blanks).toHaveLength(1);
    expect(blanks[0]!.piece.own).toBe(true);
    // The piece's grain is along X; the sides lie along Y all the same, and their design grain is as it was.
    expect(blanks[0]!.grainAxis).toBe('x');
    for (const p of blanks[0]!.setups[0]!.placements) {
      expect(p.turned).toBe(false);
      expect(parts.get(p.partId)!.grain).toBe('height');
    }
  });

  it('only fills the piece it is given to: the next blank is the usual piece', () => {
    const { blanks, job } = sides([{ size: size('30"', '40"') }]);
    expect(blanks.map((b) => [b.piece.index, b.piece.own, b.partIds.length])).toEqual([[0, true, 1], [1, false, 1]]);
    expect(blanks[1]!.whole).toBe(true);
    expect([blanks[1]!.size.width, blanks[1]!.size.height]).toEqual([job.plan.stock.width, job.plan.stock.height]);
  });
});

describe('the usual piece', () => {
  const plywood = (grain?: 'long' | 'short') => {
    const shop = createStarterShop();
    const project = createBaseCabinetProject('frameless');
    project.plan.blank.stock = size('32"', '48"');
    if (grain) project.plan.blank.grain = grain;
    return buildJob(project, shop).plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID);
  };

  it('goes on the machine whole, its parts packed from its front-left corner and the rest left behind them', () => {
    const blanks = plywood();
    expect(blanks).toHaveLength(2);
    for (const b of blanks) {
      expect(b.whole).toBe(true);
      expect(b.piece.own).toBe(false);
      expect([b.size.width, b.size.height]).toEqual([len('32"').mm, len('48"').mm]);
      // A 34-1/2" side, with its grain along the piece's 48".
      expect(b.grainAxis).toBe('y');
      expect(b.minimum.height).toBeGreaterThan(len('34-1/2"').mm);
      expect(b.minimum.height).toBeLessThan(len('40"').mm);
    }
  });

  it('cut across a sheet has its grain along its shorter side: a 34-1/2" side does not lie along 32", and gets a blank as long as it needs', () => {
    const blanks = plywood('short');
    expect(blanks).toHaveLength(2);
    for (const b of blanks) {
      expect(b.whole).toBeUndefined();
      expect(Math.max(b.size.width, b.size.height)).toBeGreaterThan(len('34-1/2"').mm);
    }
  });
});

describe('the border at a piece\'s edges', () => {
  const shop = lowRiderJobShop();
  const first = (project: Project) => buildJob(project, shop).plan.blanks[0]!;

  it('is the machine\'s unless the piece has its own, and is never less than the cut needs', () => {
    const own = (mm: number) => {
      const project = createVanityProject();
      project.plan.pieces = { 'all|mdf-3-4': [{ border: { mm, unit: 'mm' } }] };
      return first(project);
    };
    expect(first(createVanityProject()).edgeMargin).toBe(20);
    const clamped = own(12);
    expect(clamped.edgeMargin).toBe(12);
    expect(clamped.partIds).toHaveLength(2);
    expect(Math.min(...clamped.setups[1]!.placements.map((p) => p.origin.x))).toBeCloseTo(12, 6);
    expect(own(2).edgeMargin).toBe(LEAST_BORDER);
    // A wider one for screws: the blank grows by it.
    const screwed = own(30);
    expect(screwed.edgeMargin).toBe(30);
    expect(screwed.partIds).toHaveLength(1);
  });

  it('is offered smaller where that saves a piece, and the offer taken is stored on the pieces it names', () => {
    const project = createVanityProject();
    const [offer] = jobBorderOffers(project, shop, buildJob(project, shop));
    expect(offer).toMatchObject({ border: 16, from: 2, to: 1, indices: [0] });
    takeBorderOffer(project.plan, offer!);
    expect(project.plan.pieces).toEqual({ 'all|mdf-3-4': [{ border: { mm: 16, unit: 'mm' } }] });
    const job = buildJob(project, shop);
    expect(job.plan.blanks).toHaveLength(1);
    expect(jobBorderOffers(project, shop, job)).toEqual([]);
  });

  it('is offered smaller where a part is too wide for the usual piece with it: a cabinet side on a 24" piece', () => {
    const project = createBaseCabinetProject('frameless');
    const before = buildJob(project, shop);
    const wide = before.plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID);
    // 22-9/16" and 20 mm each side is more than the 23-7/8" piece: each side's blank is as wide as it needs.
    for (const b of wide) expect(b.size.width).toBeGreaterThan(before.plan.stock.width);
    const offers = jobBorderOffers(project, shop, before);
    expect(offers).toEqual([{ key: PLYWOOD, label: '3/4" Plywood', border: 17, indices: [0, 1], from: 2, to: 2, biggerFrom: 2, biggerTo: 0 }]);
    takeBorderOffer(project.plan, offers[0]!);
    for (const b of buildJob(project, shop).plan.blanks) expect(b.size.width).toBeLessThanOrEqual(before.plan.stock.width + 1e-6);
  });

  it('is not offered where the usual border costs nothing', () => {
    const project = createVanityProject();
    project.plan.blank.stock = size('48"', '96"');
    expect(jobBorderOffers(project, shop, buildJob(project, shop))).toEqual([]);
  });
});

describe('the stored choices', () => {
  it('keep only what was chosen', () => {
    const plan = createVanityProject().plan;
    setPiece(plan, 'k', 2, (piece) => (piece.border = { mm: 12, unit: 'mm' }));
    expect(plan.pieces).toEqual({ k: [{}, {}, { border: { mm: 12, unit: 'mm' } }] });
    expect(pieceChoice(plan, 'k', 2)?.border?.mm).toBe(12);
    expect(pieceChoice(plan, 'k', 5)).toBeUndefined();
    // The grain is a piece of the user's own's: it goes with the size.
    setPiece(plan, 'k', 0, (piece) => Object.assign(piece, { size: size('30"', '40"'), grain: 'x' }));
    setPiece(plan, 'k', 0, (piece) => delete piece.size);
    expect(plan.pieces!.k![0]).toEqual({});
    setPiece(plan, 'k', 2, (piece) => delete piece.border);
    expect(plan.pieces).toBeUndefined();
  });

  it('take a piece out of its list, the ones after it moving up', () => {
    const plan = createVanityProject().plan;
    plan.pieces = { k: [{ size: size('10"', '10"') }, {}, { border: { mm: 12, unit: 'mm' } }] };
    removePiece(plan, 'k', 0);
    expect(plan.pieces).toEqual({ k: [{}, { border: { mm: 12, unit: 'mm' } }] });
    removePiece(plan, 'k', 1);
    expect(plan.pieces).toBeUndefined();
  });

  it('are by batch and material, wooden handles apart', () => {
    expect(pieceKey({}, 'mdf-3-4')).toBe('all|mdf-3-4');
    expect(pieceKey({ batchId: 'batch-2' }, 'mdf-3-4', true)).toBe('batch-2|mdf-3-4|handles');
  });
});
