/**
 * The held layout (`PlanChoices.held`): once a blank is marked cut, the blanks of its job are kept as they were
 * laid out. A cut blank is a record for good; the others are held, since stock may already be sawn for them,
 * until the user repacks what is left. Kept by batch, since each batch is a job of its own.
 */
import type { HeldBlank, Id, Part, PlanChoices, PlannedBlank } from '@/model';

/** "What is left" is every part not yet cut: a blank cut from it is gone from it, so nothing of it is held. */
const LEFT_BATCH = 'left';

/** Where the job in hand keeps its held layout, or nothing when it keeps none. */
export const heldKey = (plan: Pick<PlanChoices, 'batchId'>): string | undefined => (plan.batchId === LEFT_BATCH ? undefined : (plan.batchId ?? 'all'));

/** The held layout of the job in hand. */
export const heldBlanks = (plan: Pick<PlanChoices, 'batchId' | 'held'>): HeldBlank[] => {
  const key = heldKey(plan);
  return (key && plan.held?.[key]) || [];
};

const rounded = (mm: number) => Math.round(mm * 100) / 100;
/** A part's size as a held layout remembers it, to a hundredth of a millimetre. */
export const heldSize = (part: Part) => ({ width: rounded(part.size.width), height: rounded(part.size.height) });

/**
 * The job's blanks as a layout to keep. `parts` are the job's, as designed. A blank already marked cut stays so;
 * those named in `cut` are marked cut at `at`.
 */
export function layoutToHold(blanks: PlannedBlank[], parts: Part[], cut: ReadonlySet<string> = new Set(), at = ''): HeldBlank[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return blanks.map((blank): HeldBlank => {
    // The last setup shows the parts as they were laid out, front face up: a flipped blank's first is its mirror.
    const placed = blank.setups.at(-1)?.placements ?? [];
    const when = blank.held?.cut ?? (cut.has(blank.id) ? at : undefined);
    return {
      key: blank.piece.key,
      index: blank.piece.index,
      own: blank.piece.own,
      ...(blank.whole ? { whole: true } : {}),
      materialId: blank.materialId,
      size: { width: blank.size.width, height: blank.size.height },
      minimum: { ...blank.minimum },
      edgeMargin: blank.edgeMargin,
      ...(blank.grainAxis ? { grainAxis: blank.grainAxis } : {}),
      parts: placed.flatMap((p) => {
        const part = byId.get(p.partId);
        return part ? [{ id: p.partId, at: { ...p.origin }, turned: p.turned, size: heldSize(part) }] : [];
      }),
      ...(when ? { cut: when } : {}),
    };
  });
}

/** Keeps the job's layout, with these blanks marked cut. Does nothing for a job that keeps none ("What is left"). */
export function holdWithCut(plan: PlanChoices, blanks: PlannedBlank[], parts: Part[], cut: ReadonlySet<string>, at: string): void {
  const key = heldKey(plan);
  if (key) (plan.held ??= {})[key] = layoutToHold(blanks, parts, cut, at);
}

/** A blank is not cut after all: it is held like the others. */
export function holdUncut(plan: PlanChoices, blank: PlannedBlank): void {
  const found = heldBlanks(plan).find((h) => h.key === blank.piece.key && h.index === blank.piece.index);
  if (found) delete found.cut;
  tidyHeld(plan, () => true);
}

/**
 * After parts are forgotten as cut: a cut blank loses those that are no longer cut (`isCut`, by part id), a
 * blank with none left goes, and a job with no cut blank holds nothing: it is laid out afresh again.
 */
export function tidyHeld(plan: PlanChoices, isCut: (partId: Id) => boolean): void {
  for (const [key, list] of Object.entries(plan.held ?? {})) {
    const kept = list
      .map((h) => (h.cut ? { ...h, parts: h.parts.filter((p) => isCut(p.id)) } : h))
      .filter((h) => h.parts.length > 0);
    if (kept.some((h) => h.cut)) plan.held![key] = kept;
    else delete plan.held![key];
  }
  if (plan.held && !Object.keys(plan.held).length) delete plan.held;
}

/** Before a repack: only the cut blanks are kept, and everything else is laid out afresh. */
export function dropHeldUncut(plan: PlanChoices): void {
  const key = heldKey(plan);
  if (key && plan.held?.[key]) plan.held[key] = plan.held[key]!.filter((h) => h.cut);
}
