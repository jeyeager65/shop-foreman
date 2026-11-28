/**
 * Rectangles packed onto a strip: a piece of a given width, filled from its front-left corner (where the job is
 * zeroed) toward the back, so that what is left of the piece is in one piece behind the parts and to their right.
 *
 * Each part goes, in turn, to the lowest place it fits, and of those the furthest left. Nothing here knows of
 * cabinets, grain or the machine: the caller says which parts may be turned and what is kept clear.
 */
import type { Rect } from '@/geometry/rect';
import type { Id, Mm, Point } from '@/model';

const EPS = 1e-6;

export interface PackItem {
  id: Id;
  width: Mm;
  height: Mm;
  /** May lie a quarter turn round. */
  turns: boolean;
}

export interface PackSpace {
  /** The piece's width, edge to edge. */
  width: Mm;
  /** Kept clear of parts along the front and the two sides. */
  border: Mm;
  /** Kept between two parts. */
  spacing: Mm;
  /** Where no part may lie, in the piece's coordinates, already as big as the room they need. */
  keepOut: Rect[];
}

/** The order the parts are placed in: the biggest by this first. */
export type PackOrder = 'height' | 'area' | 'width' | 'longest';
/**
 * How a part that may be turned lies: as it comes, turned, with its long side toward the back, with its long side
 * across, or whichever way ends lower.
 */
export type PackTurn = 'asIs' | 'turned' | 'upright' | 'flat' | 'lowest';

export interface Packed {
  /** Each part's front-left corner. */
  at: Map<Id, Point>;
  /** The parts that lie a quarter turn round. */
  turned: Set<Id>;
  /** How far the parts reach across the piece and toward its back. */
  right: Mm;
  top: Mm;
  /** Each part as it lies. */
  rects: Map<Id, Rect>;
}

interface Blocker extends Rect {
  /** Kept between it and a part. */
  gap: Mm;
}

/** The lowest a rectangle `w` by `h` can lie with its left edge at `x`. */
function lowestAt(x: Mm, w: Mm, h: Mm, from: Mm, blockers: Blocker[]): Mm {
  let y = from;
  for (let guard = 0; guard <= blockers.length; guard++) {
    let moved = false;
    for (const b of blockers) {
      if (x < b.x1 + b.gap - EPS && x + w > b.x0 - b.gap + EPS && y < b.y1 + b.gap - EPS && y + h > b.y0 - b.gap + EPS) {
        y = b.y1 + b.gap;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return y;
}

/**
 * Packs the parts in one order and one way of turning. Null when a part is wider than the piece between its
 * borders however it lies.
 */
export function pack(items: PackItem[], space: PackSpace, order: PackOrder = 'height', turn: PackTurn = 'asIs'): Packed | null {
  const inner = space.width - space.border;
  /** The ways one part may lie, the wanted one first. */
  const ways = (item: PackItem): { w: Mm; h: Mm; turned: boolean }[] => {
    const asIs = { w: item.width, h: item.height, turned: false };
    const round = { w: item.height, h: item.width, turned: true };
    if (!item.turns || turn === 'asIs' || Math.abs(item.width - item.height) < EPS) return [asIs];
    if (turn === 'turned') return [round];
    if (turn === 'upright') return [item.height >= item.width ? asIs : round];
    if (turn === 'flat') return [item.width >= item.height ? asIs : round];
    return [asIs, round];
  };
  const key = (item: PackItem): number => {
    const [first] = ways(item);
    const single = ways(item).length === 1;
    if (order === 'area') return item.width * item.height;
    if (order === 'longest' || !single) return Math.max(item.width, item.height);
    return order === 'width' ? first!.w : first!.h;
  };
  // A sort that keeps the order the parts came in among equals: the same job always lays out the same.
  const sorted = items.map((item, i) => ({ item, i, k: key(item) })).sort((a, b) => b.k - a.k || a.i - b.i);

  const blockers: Blocker[] = space.keepOut.map((r) => ({ ...r, gap: 0 }));
  /** How much further back a part may lie to lie further left: as far as what is kept clear reaches past the border. */
  const settle = Math.max(0, ...space.keepOut.map((r) => r.y1 - space.border));
  const at = new Map<Id, Point>();
  const rects = new Map<Id, Rect>();
  const turned = new Set<Id>();
  let right = 0;
  let top = 0;
  for (const { item } of sorted) {
    let best: { x: Mm; y: Mm; w: Mm; h: Mm; turned: boolean } | null = null;
    for (const way of ways(item)) {
      const xs = new Set<Mm>([space.border]);
      for (const b of blockers) xs.add(b.x1 + b.gap);
      for (const x of xs) {
        if (x < space.border - EPS || x + way.w > inner + EPS) continue;
        const y = lowestAt(x, way.w, way.h, space.border, blockers);
        // The lowest wins, then the furthest left; turning a part has to end lower to be worth it. A place only a
        // little lower does not win over one further left: a part goes behind what is kept clear, not round it.
        const better =
          !best ||
          (turn === 'lowest' && way.turned !== best.turned
            ? y + way.h < best.y + best.h - EPS
            : x < best.x - EPS
              ? y <= best.y + settle + EPS
              : y < best.y - settle - EPS);
        if (better) best = { x, y, ...way };
      }
    }
    if (!best) return null;
    const rect = { x0: best.x, y0: best.y, x1: best.x + best.w, y1: best.y + best.h };
    blockers.push({ ...rect, gap: space.spacing });
    at.set(item.id, { x: best.x, y: best.y });
    rects.set(item.id, rect);
    if (best.turned) turned.add(item.id);
    right = Math.max(right, rect.x1);
    top = Math.max(top, rect.y1);
  }
  return { at, turned, right, top, rects };
}

export const PACK_ORDERS: PackOrder[] = ['height', 'area', 'width', 'longest'];
export const PACK_TURNS: PackTurn[] = ['asIs', 'turned', 'upright', 'flat', 'lowest'];
