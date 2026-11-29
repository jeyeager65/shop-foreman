/**
 * How the pieces a job puts on the machine come out of the sheets its materials are bought in: each blank's
 * piece is a rectangle, fitted with the others of its material onto as many bought sheets as they need, a saw
 * cut between any two. A piece with grain lies with its grain along the sheet's length; one with none may be
 * turned. Nothing is stored: it is worked out from the blanks, for Plan's diagrams and the buying list.
 */
import type { Material, Mm, PlannedBlank, Point, SheetPlan } from '@/model';
import { nominalText } from '@/units';
import { PACK_ORDERS, type PackItem, pack } from './pack';

type Size = { width: Mm; height: Mm };

/** Tune me: a strip left on a sheet is worth naming from this size, each way. */
export const LEFTOVER_WORTH: Mm = 100;

/**
 * Tune me: how many saw cuts a row of pieces may run past the sheet. A piece is given at its nominal size
 * (three 32" pieces out of a 96" sheet), and is really a saw cut short.
 */
const NOMINAL_CUTS = 2;

/** The pieces packed on one sheet, or nothing when they do not all go on it. */
function onSheet(items: PackItem[], sheet: Size, kerf: Mm): { at: Map<string, Point>; turned: Set<string>; right: Mm; top: Mm } | null {
  const slack = NOMINAL_CUTS * kerf;
  for (const order of PACK_ORDERS) {
    const packed = pack(items, { width: sheet.width + slack, border: 0, spacing: kerf, keepOut: [] }, order, 'lowest');
    if (packed && packed.top <= sheet.height + slack + 1e-6) return packed;
  }
  return null;
}

/**
 * The bought sheets a job's blanks are cut from, material by material. `kerf` is what a saw cut takes between
 * two pieces. A blank that is a leftover of the user's is not bought and is left out; one that fits no sheet of
 * its material (or whose material is not sold in sheets) is `loose`: bought as a piece of its own size.
 */
export function sheetBreakdown(blanks: PlannedBlank[], materials: Material[], kerf: Mm, leftover: (blank: PlannedBlank) => boolean): SheetPlan[] {
  const plans: SheetPlan[] = [];
  for (const blank of blanks) {
    if (leftover(blank)) continue;
    let plan = plans.find((p) => p.materialId === blank.materialId);
    if (!plan) {
      const material = materials.find((m) => m.id === blank.materialId);
      const bought = material?.sheets?.[0];
      // A sheet's grain runs along its longer side: that side is its length here.
      const sheet = bought ? { width: Math.min(bought.x.mm, bought.y.mm), height: Math.max(bought.x.mm, bought.y.mm) } : undefined;
      plan = { materialId: blank.materialId, label: material ? `${nominalText(material.nominalThickness)} ${material.name}` : blank.materialId, ...(sheet ? { sheet } : {}), sheets: [], loose: [] };
      plans.push(plan);
    }
    plan.loose.push(blank.id);
  }
  const byId = new Map(blanks.map((b) => [b.id, b]));
  for (const plan of plans) {
    const sheet = plan.sheet;
    if (!sheet) continue;
    // Each piece as it lies on the sheet: its grain along the sheet's length; with no grain, either way.
    const item = (blank: PlannedBlank): PackItem =>
      blank.grainAxis === 'x'
        ? { id: blank.id, width: blank.size.height, height: blank.size.width, turns: false }
        : { id: blank.id, width: blank.size.width, height: blank.size.height, turns: blank.grainAxis === undefined };
    const fitsAlone = (i: PackItem) => !!onSheet([i], sheet, kerf);
    const items = plan.loose.map((id) => item(byId.get(id)!));
    const loose = items.filter((i) => !fitsAlone(i)).map((i) => i.id);
    // Biggest first, each onto the first sheet with room.
    const bins: PackItem[][] = [];
    for (const piece of items.filter((i) => !loose.includes(i.id)).sort((a, b) => b.width * b.height - a.width * a.height)) {
      const home = bins.find((bin) => onSheet([...bin, piece], sheet, kerf));
      if (home) home.push(piece);
      else bins.push([piece]);
    }
    plan.loose = loose;
    plan.sheets = bins.map((bin) => {
      const packed = onSheet(bin, sheet, kerf)!;
      const pieces = bin
        .map((i) => {
          const blank = byId.get(i.id)!;
          const turned = packed.turned.has(i.id);
          return { blankId: i.id, index: blank.index, at: packed.at.get(i.id)!, size: turned ? { width: i.height, height: i.width } : { width: i.width, height: i.height } };
        })
        .sort((a, b) => a.index - b.index);
      // What is left: the strip across the sheet behind the pieces, and the strip beside them.
      const behind = { width: sheet.width, height: sheet.height - packed.top - kerf };
      const beside = { width: sheet.width - packed.right - kerf, height: Math.min(packed.top, sheet.height) };
      const worth = (s: Size) => s.width >= LEFTOVER_WORTH && s.height >= LEFTOVER_WORTH;
      return {
        pieces,
        left: [
          ...(worth(behind) ? [{ at: { x: 0, y: packed.top + kerf }, size: behind }] : []),
          ...(worth(beside) ? [{ at: { x: packed.right + kerf, y: 0 }, size: beside }] : []),
        ],
      };
    });
  }
  return plans;
}
