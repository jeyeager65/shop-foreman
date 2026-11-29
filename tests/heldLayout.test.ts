// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { storedCases } from '@/design';
import { LEFT_BATCH_ID, forgetCut, markBlanksCut, unmarkBlankCut } from '@/job/batch';
import { type Job, buildJob, jobBorderOffers, repackJob } from '@/job/buildJob';
import { PLYWOOD_3_4_ID } from '@/libraries';
import type { CasesContext, Project } from '@/model';
import { setPiece } from '@/plan';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { len } from '@/units';
import { lowRiderJobShop, withBordersTaken } from './lowRider';

const shop = lowRiderJobShop();
const AT = '2026-11-28T12:00:00.000Z';

/** The frameless reference cabinet on the small machine, its borders taken: five blanks, the third and fourth a side each. */
const start = () => {
  const project = withBordersTaken(createBaseCabinetProject('frameless'), shop);
  return { project, job: buildJob(project, shop) };
};
const mark = (project: Project, job: Job, ...indices: number[]) =>
  markBlanksCut(project, job.plan.blanks, [...job.parts, ...job.cabinetParts], indices.map((i) => job.plan.blanks[i]!.id), 'Everything', AT);
/** Where everything lies: each blank's size and its parts' places in every setup. */
const layout = (job: Job) => job.plan.blanks.map((b) => [b.label, b.size, b.partIds, b.setups.map((s) => s.placements)]);

describe('marking a blank cut', () => {
  it('remembers its parts as cut and keeps the whole job as it was laid out, that blank for good', () => {
    const { project, job } = start();
    expect(job.plan.held).toBeUndefined();
    mark(project, job, 2);
    const after = buildJob(project, shop);
    expect(layout(after)).toEqual(layout(job));
    expect(after.files.map((f) => f.text)).toEqual(job.files.map((f) => f.text));
    expect(after.plan.blanks.map((b) => b.held)).toEqual([{}, {}, { cut: AT }, {}, {}]);
    expect(after.plan.held).toEqual({ cut: 1, waiting: 4, stale: [] });
    expect(Object.values(project.plan.cut!).map((c) => c.name)).toEqual(['Left side']);
    // By batch: this job is everything.
    expect(Object.keys(project.plan.held!)).toEqual(['all']);
  });

  it('holds the blanks not yet cut where they were when a piece or a border changes, until a repack', () => {
    const { project, job } = start();
    mark(project, job, 2);
    const fourth = job.plan.blanks[3]!;
    setPiece(project.plan, fourth.piece.key, fourth.piece.index, (piece) => (piece.border = { mm: 12, unit: 'mm' }));
    const held = buildJob(project, shop);
    expect(layout(held)).toEqual(layout(job));
    // Nothing is offered while the layout is kept.
    expect(jobBorderOffers(project, shop, held)).toEqual([]);

    repackJob(project, shop);
    const repacked = buildJob(project, shop);
    expect(repacked.plan.blanks[3]!.edgeMargin).toBe(12);
    // The cut blank has not moved, and the new layout is the one kept from now on.
    expect(layout(repacked)[2]).toEqual(layout(job)[2]);
    expect(repacked.plan.held).toEqual({ cut: 1, waiting: 4, stale: [] });
    expect(layout(buildJob(project, shop))).toEqual(layout(repacked));
  });

  it('says what the kept layout no longer shows when the design changes, and puts those parts on blanks of their own', () => {
    const { project, job } = start();
    mark(project, job, 2);
    // Two inches shallower: the sides and the drawer box's sides are another size.
    const cabinet = storedCases(project.context as CasesContext)[0]!;
    cabinet.size.depth = len(`${cabinet.size.depth.mm / 25.4 - 2}"`);
    const changed = buildJob(project, shop);
    const stale = changed.plan.held!.stale;
    expect(stale.some((line) => line.startsWith('Right side has changed size since the layout was kept'))).toBe(true);
    // The side that is cut stays on its blank, where it was, though the design has moved on under it.
    const cut = changed.plan.blanks.find((b) => b.held?.cut)!;
    expect(cut.partIds).toEqual(job.plan.blanks[2]!.partIds);
    expect(cut.size).toEqual(job.plan.blanks[2]!.size);
    expect(stale.some((line) => line.startsWith('Left side'))).toBe(false);
    // Every part the CNC cuts is still on one blank and one only.
    const onCnc = changed.plan.parts.filter((p) => p.cutOut === 'cnc').map((p) => p.partId);
    expect(changed.plan.blanks.flatMap((b) => b.partIds).sort()).toEqual([...onCnc].sort());

    repackJob(project, shop);
    const repacked = buildJob(project, shop);
    expect(repacked.plan.held!.stale).toEqual([]);
    expect(repacked.plan.blanks.filter((b) => b.materialId === PLYWOOD_3_4_ID).map((b) => !!b.held?.cut)).toEqual([true, false]);
  });

  it('is undone blank by blank: with none cut nothing is kept and the job is laid out afresh', () => {
    const { project, job } = start();
    mark(project, job, 2, 3);
    const both = buildJob(project, shop);
    expect(both.plan.held).toMatchObject({ cut: 2, waiting: 3 });
    unmarkBlankCut(project, both.plan.blanks[3]!);
    const one = buildJob(project, shop);
    expect(one.plan.held).toMatchObject({ cut: 1, waiting: 4 });
    expect(Object.values(project.plan.cut!).map((c) => c.name)).toEqual(['Left side']);
    unmarkBlankCut(project, one.plan.blanks[2]!);
    expect(project.plan.held).toBeUndefined();
    expect(project.plan.cut).toBeUndefined();
    expect(buildJob(project, shop).plan.held).toBeUndefined();
  });

  it('lets go of a blank whose parts are forgotten as cut', () => {
    const { project, job } = start();
    mark(project, job, 2, 3);
    forgetCut(project, job.plan.blanks[3]!.partIds);
    expect(project.plan.held!.all!.filter((h) => h.cut)).toHaveLength(1);
    forgetCut(project);
    expect(project.plan.held).toBeUndefined();
  });

  it('keeps nothing for "What is left": a blank cut from it is no longer in it', () => {
    const { project, job } = start();
    mark(project, job, 2);
    project.plan.batchId = LEFT_BATCH_ID;
    const left = buildJob(project, shop);
    expect(left.plan.held).toBeUndefined();
    expect(left.plan.blanks.flatMap((b) => b.partIds)).not.toContain(job.plan.blanks[2]!.partIds[0]);
    markBlanksCut(project, left.plan.blanks, [...left.parts, ...left.cabinetParts], [left.plan.blanks[0]!.id], 'What is left', AT);
    expect(Object.keys(project.plan.held!)).toEqual(['all']);
    expect(Object.keys(project.plan.cut!).length).toBeGreaterThan(1);
  });
});
