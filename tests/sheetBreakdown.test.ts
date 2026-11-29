// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { baseId } from '@/design/tags';
import { buildJob, jobLeftoverOffers } from '@/job/buildJob';
import { buildLists } from '@/job/lists';
import { MDF_ID, PLYWOOD_1_2_ID, PLYWOOD_3_4_ID, createStarterShop } from '@/libraries';
import type { Project } from '@/model';
import { takeLeftoverOffer } from '@/plan';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { formatLength, len } from '@/units';

const shop = createStarterShop();
const L = (mm: number) => formatLength(mm, { kind: 'fractionalInch', denominator: 32 });
const size = (width: string, height: string) => ({ width: len(width), height: len(height) });

/** The frameless reference cabinet on the big machine, its usual piece 32" x 48". */
const cabinet = (change?: (project: Project) => void) => {
  const project = createBaseCabinetProject('frameless');
  project.plan.blank.stock = size('32"', '48"');
  change?.(project);
  const job = buildJob(project, shop);
  return { project, job, sheets: (id: string) => job.plan.sheets.find((s) => s.materialId === id)! };
};

describe('the pieces out of the bought sheets', () => {
  it('fits each blank\'s piece on a sheet of its material, a saw cut between two, its grain along the sheet', () => {
    const { job, sheets } = cabinet();
    const plywood = sheets(PLYWOOD_3_4_ID);
    // Two 32" x 48" pieces, their grain along the 48": side by side across a 4 x 8 they are 64" wide, so one behind the other.
    expect(plywood.sheet).toEqual({ width: len('48"').mm, height: len('96"').mm });
    expect(plywood.sheets).toHaveLength(1);
    const [sheet] = plywood.sheets;
    expect(sheet!.pieces.map((p) => [p.size.width, p.size.height])).toEqual([[len('32"').mm, len('48"').mm], [len('32"').mm, len('48"').mm]]);
    expect(sheet!.pieces.map((p) => p.at.x)).toEqual([0, 0]);
    // A saw cut between them.
    expect(Math.abs(sheet!.pieces[1]!.at.y - sheet!.pieces[0]!.at.y)).toBeCloseTo(len('48"').mm + 3.175, 6);
    // Every blank is on one sheet or loose, once.
    const placed = job.plan.sheets.flatMap((s) => [...s.sheets.flatMap((x) => x.pieces.map((p) => p.blankId)), ...s.loose]);
    expect(placed.sort()).toEqual(job.plan.blanks.map((b) => b.id).sort());
  });

  it('names the strips a sheet has left', () => {
    const { sheets } = cabinet();
    // One 32" x 48" piece of 1/2" plywood on a 4 x 8: a strip behind it across the sheet, and one beside it.
    const [sheet] = sheets(PLYWOOD_1_2_ID).sheets;
    expect(sheet!.pieces).toHaveLength(1);
    expect(sheet!.left.map((s) => [L(s.size.width), L(s.size.height)])).toEqual([['48"', '47-7/8"'], ['15-7/8"', '48"']]);
    // Two of 3/4" plywood, one behind the other, fill the sheet's length: the strip beside them is left.
    expect(sheets(PLYWOOD_3_4_ID).sheets[0]!.left.map((s) => [L(s.size.width), L(s.size.height)])).toEqual([['15-7/8"', '96"']]);
  });

  it('turns a piece with no grain to save a sheet: three 32" x 48" pieces of MDF come out of one 49" x 97"', () => {
    const { sheets } = cabinet((project) => {
      // A piece each for three blanks of MDF.
      project.plan.pieces = { [`all|${MDF_ID}`]: [{ size: size('32"', '10"') }, { size: size('32"', '48"') }, { size: size('32"', '48"') }, { size: size('32"', '48"') }] };
    });
    const mdf = sheets(MDF_ID);
    expect(mdf.sheets.length).toBeLessThanOrEqual(2);
    for (const sheet of mdf.sheets) {
      for (const p of sheet.pieces) {
        expect(p.at.x + p.size.width).toBeLessThanOrEqual(len('49"').mm + 1e-6);
        expect(p.at.y + p.size.height).toBeLessThanOrEqual(len('97"').mm + 1e-6);
      }
    }
  });

  it('counts the buying list from it', () => {
    const { project, job } = cabinet();
    const rows = buildLists(job, project, shop, L).buying.filter((r) => r.material === '3/4" Plywood');
    expect(rows[0]).toMatchObject({ unit: 'sheet', size: { width: len('48"').mm, height: len('96"').mm } });
    expect(rows[0]!.note).toContain('or the CNC: the pieces for blanks 2, 3, cut from one sheet as Plan shows.');
  });

  it('leaves loose a blank that fits no sheet: bought as a piece of its own size', () => {
    const { project, job, sheets } = cabinet((p) => {
      p.plan.pieces = { [`all|${PLYWOOD_3_4_ID}`]: [{ size: size('48"', '60"'), grain: 'x' }] };
    });
    // 60" across the grain does not lie across a 48" sheet.
    const own = job.plan.blanks.find((b) => b.piece.own)!;
    expect(sheets(PLYWOOD_3_4_ID).loose).toEqual([own.id]);
    const rows = buildLists(job, project, shop, L).buying.filter((r) => r.material === '3/4" Plywood');
    expect(rows.some((r) => r.unit === 'piece' && r.note.includes('bigger than a sheet'))).toBe(true);
  });
});

describe('leftovers', () => {
  const PLYWOOD = `all|${PLYWOOD_3_4_ID}`;
  /**
   * Each side on a 24" x 50" piece of the user's own, and the toe kick, moved to the CNC, on a third blank: the
   * usual 32" x 48" piece for one board 22-9/16" x 4-1/2", which takes a second sheet.
   */
  const withToeKick = () => {
    const project = createBaseCabinetProject('frameless');
    project.plan.blank.stock = size('32"', '48"');
    project.plan.pieces = { [PLYWOOD]: [{ size: size('24"', '50"'), border: { mm: 17, unit: 'mm' } }, { size: size('24"', '50"'), border: { mm: 17, unit: 'mm' } }] };
    const kick = buildJob(project, shop).cabinetParts.find((p) => p.name === 'Toe kick')!;
    project.plan.parts = { [baseId(kick.id)]: { cutOut: 'cnc' } };
    return project;
  };
  const plywood = (project: Project) => {
    const job = buildJob(project, shop);
    return { job, blanks: job.plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID) };
  };

  it('a strip the bought sheet has left is offered to a blank whose parts fit on it', () => {
    const project = withToeKick();
    const { job, blanks } = plywood(project);
    expect(blanks.map((b) => [b.partIds.length, b.piece.own])).toEqual([[1, true], [1, true], [1, false]]);
    expect(job.plan.sheets.find((x) => x.materialId === PLYWOOD_3_4_ID)!.sheets).toHaveLength(2);
    const offers = jobLeftoverOffers(project, shop, job).filter((o) => o.key === PLYWOOD);
    expect(offers).toHaveLength(1);
    // Without the third blank's own piece one sheet is enough: the two sides' pieces lie side by side across it, and 48" x 45-7/8" is left behind them.
    expect(offers[0]).toMatchObject({ blankId: blanks[2]!.id, index: 2, sheet: 1, grain: 'y' });
    expect([L(offers[0]!.size.width), L(offers[0]!.size.height)]).toEqual(['48"', '45-7/8"']);
  });

  it("taken, the blank is a piece of the user's own of that size, with the same parts, and is not bought", () => {
    const project = withToeKick();
    const before = plywood(project);
    const [offer] = jobLeftoverOffers(project, shop, before.job).filter((o) => o.key === PLYWOOD);
    takeLeftoverOffer(project.plan, offer!);
    expect(project.plan.pieces![PLYWOOD]![2]).toMatchObject({ leftover: true, grain: 'y', size: { width: { mm: offer!.size.width }, height: { mm: offer!.size.height } } });
    const after = plywood(project);
    const blank = after.blanks[2]!;
    expect(blank.piece).toEqual({ key: PLYWOOD, index: 2, own: true, leftover: true });
    expect(blank.partIds).toEqual(before.blanks[2]!.partIds);
    expect(after.job.plan.warnings.filter((w) => w.code === 'blankTooSmall' || w.code === 'pieceUnused')).toEqual([]);
    // One sheet is bought where two were, and the list says the third blank is a leftover.
    const sheets = after.job.plan.sheets.find((x) => x.materialId === PLYWOOD_3_4_ID)!;
    expect(sheets.sheets).toHaveLength(1);
    expect(sheets.sheets.flatMap((x) => x.pieces.map((p) => p.blankId))).toEqual([after.blanks[0]!.id, after.blanks[1]!.id]);
    const row = buildLists(after.job, project, shop, L).buying.find((r) => r.material === '3/4" Plywood')!;
    expect(row.note).toContain(`Blank ${blank.index} is a leftover: not bought.`);
    // Nothing more is offered for it.
    expect(jobLeftoverOffers(project, shop, after.job).filter((o) => o.key === PLYWOOD)).toEqual([]);
  });

  it('are not offered where a material has one blank, nor where no sheet is saved', () => {
    const { project, job } = cabinet();
    // One blank of MDF and one of 1/2" plywood; the two sides' pieces come out of one sheet whichever is cut from what.
    expect(jobLeftoverOffers(project, shop, job)).toEqual([]);
  });
});
