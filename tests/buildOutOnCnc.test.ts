// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { baseId } from '@/design/tags';
import { buildJob } from '@/job/buildJob';
import { createStarterShop } from '@/libraries';
import { createBaseCabinetProject } from '@/samples/cabinet';

/** A face frame cabinet's slides are hung on build-out strips on the case sides. */
describe('a build-out strip', () => {
  const shop = createStarterShop();
  const strips = (job: ReturnType<typeof buildJob>) => job.cabinetParts.filter((p) => p.role === 'buildOut');
  const planOf = (job: ReturnType<typeof buildJob>, id: string) => job.plan.parts.find((p) => p.partId === id)!;

  it('is ripped on the saw unless the user says otherwise, with the CNC on offer', () => {
    const job = buildJob(createBaseCabinetProject('faceFrame'), shop);
    expect(strips(job).length).toBeGreaterThan(0);
    for (const strip of strips(job)) {
      const plan = planOf(job, strip.id);
      expect(plan.suggested).toBe('tableSaw');
      expect(plan.cutOut).toBe('tableSaw');
      expect(plan.options).toEqual(['cnc', 'tableSaw', 'circularSaw']);
      expect(plan.reason).toContain('Or cut it out on the CNC');
      expect(job.plan.blanks.some((b) => b.partIds.includes(strip.id))).toBe(false);
    }
  });

  it('moved to the CNC is laid out on a blank of its material and cut out there', () => {
    const project = createBaseCabinetProject('faceFrame');
    const before = buildJob(project, shop);
    project.plan.parts = Object.fromEntries(strips(before).map((s) => [baseId(s.id), { cutOut: 'cnc' as const }]));
    const job = buildJob(project, shop);
    for (const strip of strips(job)) {
      expect(planOf(job, strip.id).cutOut).toBe('cnc');
      const blank = job.plan.blanks.filter((b) => b.partIds.includes(strip.id));
      expect(blank).toHaveLength(1);
      expect(blank[0]!.materialId).toBe(strip.materialId);
    }
    expect(job.plan.warnings.filter((w) => w.code === 'blankTooSmall' || w.code === 'stockTooSmall' || w.code === 'unsupported')).toEqual([]);
    expect(job.files.length).toBeGreaterThanOrEqual(before.files.length);
  });

  it('is the only solid-wood part offered the CNC: a face frame\'s stile is not', () => {
    const job = buildJob(createBaseCabinetProject('faceFrame'), shop);
    const stile = job.cabinetParts.find((p) => p.role === 'frameStile')!;
    expect(planOf(job, stile.id).options).not.toContain('cnc');
  });
});
