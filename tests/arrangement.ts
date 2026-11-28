import type { PlannedBlank } from '@/model';

/**
 * How a blank's parts lie, in a word, read from where its last setup has them: `row` when they are side by
 * side, `column` when they are one behind the other, else how many are in each row from the front back.
 */
export function arrangementOf(blank: PlannedBlank): 'row' | 'column' | number[] {
  const placed = [...blank.setups.at(-1)!.placements].sort((a, b) => a.origin.y - b.origin.y);
  const rows: number[] = [];
  let y = Number.NEGATIVE_INFINITY;
  for (const p of placed) {
    // Parts in one row start within a little of each other: one behind the probe's corner or a pin starts further back.
    if (p.origin.y - y > 15) {
      rows.push(0);
      y = p.origin.y;
    }
    rows[rows.length - 1]!++;
  }
  if (rows.length <= 1) return 'row';
  return rows.every((n) => n === 1) ? 'column' : rows;
}
