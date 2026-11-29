// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cabinetIdOf } from '@/design/tags';
import { BATCH_KINDS, batchKindOf } from '@/job/batch';
import { type Job, buildJob, jobGroupingCost } from '@/job/buildJob';
import { createStarterShop } from '@/libraries';
import type { Part, Project } from '@/model';
import { createShopReferenceProject } from '@/samples/cabinet';

const shop = createStarterShop();

/** The seven-cabinet job, packed as `grouping` says. */
const job = (grouping?: 'cabinet' | 'kind') => {
  const project = createShopReferenceProject();
  if (grouping) project.plan.grouping = grouping;
  return { project, job: buildJob(project, shop) };
};

/** For each material, its blanks in order, each as the groups (by `rank`) of the parts on it. */
function groupsOnBlanks(built: Job, rank: (part: Part) => number): number[][][] {
  const parts = new Map([...built.parts, ...built.cabinetParts].map((p) => [p.id, p]));
  const keys = [...new Set(built.plan.blanks.map((b) => b.piece.key))];
  return keys.map((key) => built.plan.blanks.filter((b) => b.piece.key === key).map((b) => b.partIds.map((id) => rank(parts.get(id)!))));
}
/** A group starts on the piece the one before it ended on: no blank has a group earlier than the last of the blank before it. */
const inTurn = (materials: number[][][]) => materials.every((blanks) => blanks.every((ranks, i) => i === 0 || Math.min(...ranks) >= Math.max(...blanks[i - 1]!)));

const cabinetRank = (project: Project, built: Job) => {
  const owner = cabinetIdOf(project);
  const places = new Map<string | undefined, number>();
  for (const part of [...built.parts, ...built.cabinetParts]) if (!places.has(owner(part.id))) places.set(owner(part.id), places.size);
  return (part: Part) => places.get(owner(part.id))!;
};
const kindRank = (part: Part) => BATCH_KINDS.findIndex((k) => k.value === batchKindOf(part));

describe('keeping parts together on the stock', () => {
  const tightest = job();

  it('the tightest packing mixes the cabinets over the blanks', () => {
    expect(inTurn(groupsOnBlanks(tightest.job, cabinetRank(tightest.project, tightest.job)))).toBe(false);
    expect(jobGroupingCost(tightest.project, shop, tightest.job)).toBeUndefined();
  });

  it('cabinet by cabinet: each cabinet\'s parts follow the one before, a cabinet starting on the piece the last ended on', () => {
    const { project, job: built } = job('cabinet');
    const groups = groupsOnBlanks(built, cabinetRank(project, built));
    expect(inTurn(groups)).toBe(true);
    // More than one cabinet shares a piece somewhere: a new cabinet does not start a fresh sheet.
    expect(groups.some((blanks) => blanks.some((ranks) => new Set(ranks).size > 1))).toBe(true);
    // The same parts, each on one blank.
    expect(built.plan.blanks.flatMap((b) => b.partIds).sort()).toEqual(tightest.job.plan.blanks.flatMap((b) => b.partIds).sort());
    expect(built.plan.warnings.filter((w) => w.code === 'blankTooSmall' || w.code === 'stockTooSmall')).toEqual([]);
  });

  it('by kind of part: cases, then drawer boxes, then fronts', () => {
    const { job: built } = job('kind');
    expect(inTurn(groupsOnBlanks(built, kindRank))).toBe(true);
    expect(built.plan.blanks.flatMap((b) => b.partIds).sort()).toEqual(tightest.job.plan.blanks.flatMap((b) => b.partIds).sort());
  });

  it('says what it costs in pieces of stock beside the tightest packing', () => {
    for (const grouping of ['cabinet', 'kind'] as const) {
      const { project, job: built } = job(grouping);
      const cost = jobGroupingCost(project, shop, built)!;
      expect(cost.grouped).toBe(built.plan.blanks.length);
      expect(cost.tightest).toBe(tightest.job.plan.blanks.length);
    }
  });
});
