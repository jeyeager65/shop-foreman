/**
 * The user's choices for the pieces of stock put on the machine (`PlanChoices.pieces`): read and changed here,
 * so that only what was chosen is stored.
 */
import type { PieceChoice, PlanChoices } from '@/model';

/** The user's choice for one piece of a material, if any. */
export const pieceChoice = (plan: Pick<PlanChoices, 'pieces'>, key: string, index: number): PieceChoice | undefined => plan.pieces?.[key]?.[index];

/** Changes the choice for one piece, then drops what is empty: a piece with nothing chosen at the end of its list, a material with no piece. */
export function setPiece(plan: PlanChoices, key: string, index: number, change: (piece: PieceChoice) => void): void {
  const pieces = (plan.pieces ??= {});
  const list = (pieces[key] ??= []);
  while (list.length <= index) list.push({});
  const piece = list[index]!;
  change(piece);
  // The grain, and being a leftover, are said of a piece of the user's own only.
  if (!piece.size) {
    delete piece.grain;
    delete piece.leftover;
  }
  while (list.length && Object.keys(list.at(-1)!).length === 0) list.pop();
  if (!list.length) delete pieces[key];
  if (!Object.keys(pieces).length) delete plan.pieces;
}

/** Takes one piece out of its material's list: the pieces after it move up one. */
export function removePiece(plan: PlanChoices, key: string, index: number): void {
  const list = plan.pieces?.[key];
  if (!list || index >= list.length) return;
  list.splice(index, 1);
  setPiece(plan, key, 0, () => {});
}
