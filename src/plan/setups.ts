import { type Rect, asRect, insetRect, rectsOverlap } from '@/geometry/rect';
import type { Feature, Id, MachineProfile, Mm, Operation, OperationKind, Part, PlanWarning, Point, Setup } from '@/model';
import { PACK_ORDERS, PACK_TURNS, type PackItem, type PackOrder, type PackTurn, type Packed, pack } from './pack';
import { pinHoleDiameter } from './tools';

/** Cutting order inside a setup. The cutout is last so parts stay attached. */
const KIND_ORDER: OperationKind[] = [
  'hingeCup',
  'pinHole',
  // Holes and grooves usually share the small bit, dados and rabbets the big one with the cutout.
  'holes',
  'groove',
  // Before the dados and the cutout, which share a bit: the ball nose is one change, not two.
  'pocketHole',
  // Round the pockets the ball nose has just cut.
  'pocketLedge',
  'pocketClear',
  'dado',
  'rabbet',
  'vBevel',
  // After a panel is cleared: a pattern on its floor is cut down from there. (A lazy susan's slots are end mill work too.)
  'slot',
  'edgeProfile',
  'cutout',
];
/** Work cut into whichever face its features are on. */
const FACE_KINDS: OperationKind[] = ['dado', 'rabbet', 'groove', 'slot', 'holes', 'pocketHole', 'pocketLedge'];
/** Work that is always on the front face. */
const FRONT_KINDS: OperationKind[] = ['pocketClear', 'vBevel', 'edgeProfile'];

/** Room kept around each part for the cutout and edge cuts when placing pins and the probe. */
const PART_ALLOWANCE: Mm = 10;

/**
 * A tiled blank (longer than the cutting area, cut in two set-ups, slid along Y on
 * pins between them). All tune me.
 */
/** The waste left at each side of a tiled blank: the pins stand in it, clear of the cut round the part. */
export const TILE_SIDE_MARGIN: Mm = 35;
/** How far from the blank's front edge the front pair of pin holes is. */
export const TILE_PIN_FROM_FRONT: Mm = 45;
/** Kept between the end of what a set-up cuts and the end of the machine's travel. */
export const TILE_REACH_MARGIN: Mm = 25;
/** How far each set-up cuts past the join into the other's band. */
export const TILE_OVERLAP: Mm = 1;
/** Kept between the join and a hole, so no hole is cut half in each set-up when there is room to avoid it. */
const TILE_CLEAR_OF_HOLE: Mm = 8;

/** Whether a blank of this size is tiled on this machine: too long for its cutting area, within what may hang over the ends, and no wider than X allows. */
export function isTiled(blank: { width: Mm; height: Mm }, machine: MachineProfile): boolean {
  const tiling = machine.tiling;
  return !!tiling && blank.height > machine.cuttingArea.y.mm + EPS && blank.height <= tiling.maxLength.mm + EPS && blank.width <= machine.cuttingArea.x.mm + EPS;
}

const isCnc = (op: Operation) => op.method === 'cnc' && op.kind !== 'install';

/**
 * The face that must be up for an operation to cut one of its features. Undefined when
 * either will do: a cutout goes from whichever face is up.
 */
export function workFace(op: Operation, feature: Feature): 'A' | 'B' | undefined {
  if (FRONT_KINDS.includes(op.kind)) return 'A';
  if (op.kind === 'hingeCup') return 'B';
  if (FACE_KINDS.includes(op.kind)) return feature.face === 'B' ? 'B' : 'A';
  return undefined;
}

/** For each part, the faces its CNC work is tied to. */
function facesWorked(ops: Operation[], parts: Part[]): Map<Id, Set<'A' | 'B'>> {
  const worked = new Map<Id, Set<'A' | 'B'>>();
  for (const op of ops) {
    if (!isCnc(op) || op.source.kind !== 'features') continue;
    for (const ref of op.source.refs) {
      const feature = parts.find((p) => p.id === ref.partId)?.features.find((f) => f.id === ref.featureId);
      const face = feature && workFace(op, feature);
      if (!face) continue;
      if (!worked.has(ref.partId)) worked.set(ref.partId, new Set());
      worked.get(ref.partId)!.add(face);
    }
  }
  return worked;
}

/**
 * A flip is needed only when some part has CNC work tied to both of its faces. A part
 * whose work is all on its back is laid back face up instead, and a cutout can go
 * from either face.
 */
export function needsFlip(ops: Operation[], parts: Part[]): boolean {
  return [...facesWorked(ops, parts).values()].some((faces) => faces.size === 2);
}

export interface Blank {
  width: Mm;
  height: Mm;
  thickness: Mm;
}

/** Used when a saved machine profile has no edge margin yet. */
export const DEFAULT_EDGE_MARGIN: Mm = 20;
/** Used when a saved machine profile has no sheet trim yet: 1/8" for a saw kerf. */
export const DEFAULT_SHEET_TRIM: Mm = 3.175;
/** Stock sizes are rounded up to the next 1/8". */
const STOCK_STEP: Mm = 25.4 / 8;
const EPS = 1e-6;

type Size = { width: Mm; height: Mm };

/** Tune me: how much smaller a blank must come out for parts with no grain to be turned on it. */
const TURN_GAIN = 0.02;

/** What a flip pin needs clear round its centre, out to the edge of a part. */
const pinClear = (machine: MachineProfile): Mm => pinHoleDiameter(machine) / 2 + PART_ALLOWANCE / 2 + PART_ALLOWANCE;

/**
 * Where no part may lie on a blank of this width: on a blank that is flipped, the front flip pin, on the line it
 * is turned about (the rear pin is behind the parts and only makes the blank longer, `lengthFor`). The probe's
 * square of uncut surface may be on a part (`probeSpot`), so its corner is kept clear only when asked
 * (`probeCorner`: no part has room for it): the front-left corner, and on a flipped blank the same corner as it
 * lies turned over, its front-right.
 */
function keptClear(machine: MachineProfile, width: Mm, flip: boolean, probeCorner: boolean): Rect[] {
  const probe = machine.probe.edgeInset + machine.probe.clearSquare + PART_ALLOWANCE;
  const corners = probeCorner ? [{ x0: 0, y0: 0, x1: probe, y1: probe }, ...(flip ? [{ x0: width - probe, y0: 0, x1: width, y1: probe }] : [])] : [];
  if (!flip) return corners;
  const pin = pinClear(machine);
  return [...corners, { x0: width / 2 - pin, y0: 0, x1: width / 2 + pin, y1: machine.nesting.pinInset + pin }];
}

/** How long the blank must be for these parts: the border behind them, and room for the rear flip pin behind any part on its line. */
function lengthFor(packed: Packed, machine: MachineProfile, width: Mm, border: Mm, flip: boolean): Mm {
  let length = packed.top + border;
  if (!flip) return length;
  const pin = pinClear(machine);
  for (const r of packed.rects.values()) {
    if (r.x0 < width / 2 + pin - EPS && r.x1 > width / 2 - pin + EPS) length = Math.max(length, r.y1 + pin + machine.nesting.pinInset);
  }
  return length;
}

const roundUp = (v: Mm) => Math.ceil(v / STOCK_STEP - 1e-9) * STOCK_STEP;
/**
 * The stock can be turned on the machine, so either way round counts, unless it is
 * `fixed`: a sheet with grain, whose blank must lie the way the parts' grain needs.
 */
const within = (b: Size, limit: Size, fixed = false) =>
  (b.width <= limit.width + EPS && b.height <= limit.height + EPS) ||
  (!fixed && b.width <= limit.height + EPS && b.height <= limit.width + EPS);

interface Packing {
  packed: Packed;
  /** The blank, before its length is rounded. */
  size: Size;
}

/**
 * The parts packed on a piece no wider than `width`, and the blank made as narrow as they leave it. A blank that
 * is flipped is turned about its middle, so what is kept clear moves with its width: it is packed again at each
 * narrower width, for as long as the blank gets smaller.
 */
function packWithin(items: PackItem[], machine: MachineProfile, width: Mm, border: Mm, flip: boolean, probeCorner: boolean, order: PackOrder, turn: PackTurn): Packing | null {
  let found: Packing | null = null;
  let w = width;
  for (let i = 0; i < 6; i++) {
    const packed = pack(items, { width: w, border, spacing: machine.nesting.partSpacing, keepOut: keptClear(machine, w, flip, probeCorner) }, order, turn);
    if (!packed) break;
    const size = { width: w, height: lengthFor(packed, machine, w, border, flip) };
    if (found && size.width * size.height >= found.size.width * found.size.height - EPS) break;
    found = { packed, size };
    const narrower = Math.min(w, roundUp(packed.right + border));
    if (narrower >= w - EPS) break;
    w = narrower;
  }
  return found;
}

export interface BlankLayout {
  /** The smallest blank that works, rounded up to the next 1/8" where the stock allows. */
  blank: Size;
  /** Each part's front-left corner on the blank, seen with the front face up. */
  placements: Map<Id, Point>;
  /** The parts the layout turned a quarter turn round (of those it was free to turn). */
  turned: Set<Id>;
  /** The border kept clear of parts at the blank's edges. */
  edgeMargin: Mm;
  warnings: PlanWarning[];
}

/** `free`: the parts that may be turned by the layout: all of them, none, or those named. */
const itemsOf = (parts: Part[], free: boolean | ReadonlySet<Id> = false): PackItem[] =>
  parts.map((p) => ({ id: p.id, width: p.size.width, height: p.size.height, turns: free === true || (free !== false && free.has(p.id)) }));

/** What a layout is asked for, beyond the parts. */
export interface LayoutAsk {
  /** The piece of stock the blank is cut from: the blank is no bigger. Left out: as big as the machine cuts. */
  stock?: Size;
  /** The stock may not be turned on the machine (its grain runs along its height or width as given). */
  fixed?: boolean;
  /** The blank may be as long as the machine tiles: for one part too long for the cutting area. Its side waste is wide enough for the pins. */
  tile?: boolean;
  /** The parts the layout may turn a quarter turn, which it does only where it saves real area: all (`true`: a material with no grain) or those named. */
  free?: boolean | ReadonlySet<Id>;
  /** The first layout that fits, for asking whether a set of parts fits at all. */
  quick?: boolean;
  /** Keep the blank's front corner clear for the probe: when no part has room for its square (`probeOnBlank`). */
  probeCorner?: boolean;
  /** The border kept clear of parts at the blank's edges. Left out: the machine's. Never less than the cut round a part needs. */
  border?: Mm;
}

/** The least border a piece may be given: what the cut round a part needs. */
export const LEAST_BORDER: Mm = PART_ALLOWANCE;

/** The border a layout keeps: the one asked for or the machine's, never less than the cut needs, and on a tiled blank wide enough for its pins. */
export function borderOf(machine: MachineProfile, asked?: Mm, tiled = false): Mm {
  return Math.max(asked ?? machine.nesting.edgeMargin ?? DEFAULT_EDGE_MARGIN, tiled ? TILE_SIDE_MARGIN : LEAST_BORDER);
}

const turnsFor = (items: PackItem[], quick: boolean): PackTurn[] => (items.some((i) => i.turns) ? (quick ? ['asIs', 'lowest'] : PACK_TURNS) : ['asIs']);

/**
 * Lays the parts out on a blank and says how big the blank must be, within the piece of stock it is cut from
 * and the machine. The parts are packed from the blank's front-left corner, where the job is zeroed, toward its
 * back, so the blank is one cut across the stock and what is left of the stock is in one piece. Several orders
 * of placing them are tried and the smallest blank kept. The border is never squeezed: parts that do not fit
 * with it do not fit, and the result is then the layout that would, with a warning.
 *
 * `parts` are as they lie on the blank: a part turned for its grain comes in with its width and height swapped.
 */
export function chooseLayout(ops: Operation[], parts: Part[], machine: MachineProfile, ask: LayoutAsk = {}): BlankLayout {
  const { stock, fixed = false, quick = false, probeCorner = false } = ask;
  const long = ask.tile && machine.tiling ? machine.tiling.maxLength.mm : undefined;
  const border = borderOf(machine, ask.border, !!long);
  const area: Size = { width: machine.cuttingArea.x.mm, height: long ?? machine.cuttingArea.y.mm };
  const flip = needsFlip(ops, parts);
  const items = itemsOf(parts, ask.free);
  const turns = turnsFor(items, quick);
  const orders: PackOrder[] = quick ? ['height'] : PACK_ORDERS;
  // The piece the blank is cut from, each way round it may lie, no bigger than the machine cuts.
  const ways: [Mm, Mm][] = stock ? (fixed || Math.abs(stock.width - stock.height) < EPS ? [[stock.width, stock.height]] : [[stock.width, stock.height], [stock.height, stock.width]]) : [[area.width, area.height]];
  const pieces = ways.map(([across, along]) => ({ width: Math.min(across, area.width), height: Math.min(along, area.height) }));

  interface Found {
    blank: Size;
    packed: Packed;
  }
  const attempt = (): Found | null => {
    let plain: Found | null = null;
    let any: Found | null = null;
    const areaOf = (f: Found) => f.blank.width * f.blank.height;
    for (const piece of pieces) {
      for (const turn of turns) {
        for (const order of orders) {
          const packing = packWithin(items, machine, piece.width, border, flip, probeCorner, order, turn);
          if (!packing) continue;
          const rounded = roundUp(packing.size.height);
          const height = rounded <= piece.height + EPS ? rounded : packing.size.height;
          if (height > piece.height + EPS) continue;
          const found = { blank: { width: packing.size.width, height }, packed: packing.packed };
          if (quick) return found;
          if (packing.packed.turned.size === 0 && (!plain || areaOf(found) < areaOf(plain) - EPS)) plain = found;
          if (!any || areaOf(found) < areaOf(any) - EPS) any = found;
        }
      }
    }
    // Parts are left as they come unless turning some saves real area.
    return plain && any && areaOf(any) >= areaOf(plain) * (1 - TURN_GAIN) ? plain : any;
  };

  const found = attempt();
  if (found) return { blank: found.blank, placements: found.packed.at, turned: found.packed.turned, edgeMargin: border, warnings: [] };

  // Nothing fits: show what would be needed, the parts side by side.
  const spacing = machine.nesting.partSpacing;
  const across = parts.reduce((sum, p) => sum + p.size.width, 0) + spacing * Math.max(0, parts.length - 1) + 2 * border;
  const packing = packWithin(itemsOf(parts), machine, across, border, flip, probeCorner, 'height', 'asIs')!;
  const blank = { width: roundUp(packing.size.width), height: roundUp(packing.size.height) };
  return {
    blank,
    placements: packing.packed.at,
    turned: new Set(),
    edgeMargin: border,
    warnings: [{
      code: 'stockTooSmall',
      message: stock && !within(blank, stock, fixed)
        ? 'These parts do not fit on one piece of your stock.'
        : `These parts do not fit in the ${machine.name}'s cutting area on one blank.`,
    }],
  };
}

/**
 * For a piece of the user's own, which is the blank as it lies on the machine: the parts packed on it from its
 * front-left corner, so what is left of it is one piece across its back. `fits` is false when they do not all go
 * on it with the border: they are then placed all the same, and the setups say what is wrong. `used` is how much
 * of the piece the parts take, from its front.
 */
export function layoutOn(ops: Operation[], parts: Part[], piece: Size, machine: MachineProfile, ask: LayoutAsk = {}): { layout: BlankLayout; fits: boolean; used: Mm } {
  const { quick = false, probeCorner = false } = ask;
  const border = borderOf(machine, ask.border, !!ask.tile && isTiled(piece, machine));
  const flip = needsFlip(ops, parts);
  const items = itemsOf(parts, ask.free);
  const space = { width: piece.width, border, spacing: machine.nesting.partSpacing, keepOut: keptClear(machine, piece.width, flip, probeCorner) };
  const done = (packed: Packed, used: Mm, fits: boolean) => ({ layout: { blank: { ...piece }, placements: packed.at, turned: packed.turned, edgeMargin: border, warnings: [] }, fits, used: Math.min(piece.height, roundUp(used)) });
  type Found = { packed: Packed; used: Mm };
  let plain: Found | null = null;
  let any: Found | null = null;
  let over: Packed | null = null;
  search: for (const turn of turnsFor(items, quick)) {
    for (const order of quick ? (['height'] as PackOrder[]) : PACK_ORDERS) {
      const packed = pack(items, space, order, turn);
      if (!packed) continue;
      const used = lengthFor(packed, machine, piece.width, border, flip);
      if (used > piece.height + EPS) {
        over ??= packed;
        continue;
      }
      if (packed.turned.size === 0 && (!plain || used < plain.used - EPS)) plain = { packed, used };
      if (!any || used < any.used - EPS) any = { packed, used };
      if (quick) break search;
    }
  }
  const found = plain && any && any.used >= plain.used * (1 - TURN_GAIN) ? plain : any;
  if (found) return done(found.packed, found.used, true);
  // Too much for the piece: behind one another past its back, or (a part wider than it) past its side.
  const spilt = over ?? pack(itemsOf(parts), { ...space, width: Number.MAX_SAFE_INTEGER, keepOut: [] })!;
  return done(spilt, piece.height, false);
}

/** How far inside a part's edges the probe's square stays: clear of the cut round it and of an eased edge. */
const PROBE_FROM_EDGE: Mm = PART_ALLOWANCE;
/** Kept between the probe's square and anything cut into the face it stands on. */
const PROBE_FROM_CUT: Mm = 5;
/** Tune me: a probe spot further than this from the front-left corner is said, with where it is. */
const PROBE_NEAR: Mm = 150;

/** Where the probe's square may stand on a part as it lies: inside `inner`, off every rectangle of `cut`. */
interface ProbeHost {
  inner: Rect;
  cut: Rect[];
}

/** A part as the probe's square meets it: the room round it that is cut, and where on it the square may stand, if anywhere. */
interface ProbePart {
  around: Rect;
  host: ProbeHost | null;
}

/**
 * Where on a part the probe plate may sit: on its top surface as it lies in this setup, never over anything
 * cut into that face, whichever bit and whenever in the setup it is cut (the bit is probed again at every
 * change). `part` is as it lies (a turned one with its sizes swapped; its features are as designed). None for a
 * part whose outline is not its rectangle, or with pocket holes in the face that is up.
 */
function probeHost(part: Part, origin: Point, turned: boolean, mirrored: boolean, up: 'A' | 'B'): ProbeHost | null {
  if (part.shaped || part.tabbed) return null;
  // As designed: a turned part lies a quarter turn anticlockwise, its X along the blank's Y (as the toolpaths place it).
  const width = turned ? part.size.height : part.size.width;
  const height = turned ? part.size.width : part.size.height;
  const point = (q: Point): Point =>
    turned ? { x: origin.x + (mirrored ? q.y : height - q.y), y: origin.y + q.x } : { x: origin.x + (mirrored ? width - q.x : q.x), y: origin.y + q.y };
  const box = (points: Point[], grow: Mm): Rect => {
    const at = points.map(point);
    return { x0: Math.min(...at.map((q) => q.x)) - grow, y0: Math.min(...at.map((q) => q.y)) - grow, x1: Math.max(...at.map((q) => q.x)) + grow, y1: Math.max(...at.map((q) => q.y)) + grow };
  };
  const cut: Rect[] = [];
  for (const f of part.features) {
    if (f.kind === 'cutout') {
      // An opening through the part; its own outline must be its rectangle.
      if (f.inside) cut.push(box(f.outline, PROBE_FROM_CUT));
      else if (!asRect(f.outline)) return null;
    } else if (f.kind === 'pocketHole') {
      if (f.face === up) return null;
    } else if (f.kind === 'pocket' || f.kind === 'bevel') {
      // Always cut from the front; a bevel is as wide as it is deep, about its line.
      if (up === 'A') cut.push(box(f.kind === 'pocket' ? f.outline : f.path, PROBE_FROM_CUT + (f.kind === 'bevel' ? f.depth : 0)));
    } else if (f.kind === 'cup') {
      if (up === 'B') cut.push(box([f.center], f.diameter / 2 + PROBE_FROM_CUT));
    } else if (f.kind === 'hole') {
      // In the face that is up, or right through from the other.
      if ((f.face === 'B' ? 'B' : 'A') === up || f.depth >= part.size.thickness - EPS) cut.push(box([f.center], f.diameter / 2 + PROBE_FROM_CUT));
    } else if (f.kind === 'dado') {
      if (f.face === up) cut.push(box(f.outline, PROBE_FROM_CUT));
    } else if (f.kind === 'slot') {
      if (f.face === up) cut.push(box(f.path, f.width / 2 + PROBE_FROM_CUT));
    }
    // An eased edge is within `PROBE_FROM_EDGE` of the outline.
  }
  const inner = insetRect({ x0: origin.x, y0: origin.y, x1: origin.x + part.size.width, y1: origin.y + part.size.height }, PROBE_FROM_EDGE);
  return { inner, cut };
}

/**
 * The probe spot: a square of uncut top surface as near the blank's front-left corner as there is one. It may
 * be on the waste, clear of the cut round every part and of the pins (`keepOut`), or on a part, inside its edges
 * and clear of everything cut into its face.
 */
function probeSpot(machine: MachineProfile, blank: Blank, keepOut: Rect[], parts: ProbePart[]): { at: Point; note?: string } | null {
  const { clearSquare: size, edgeInset } = machine.probe;
  const step = 5;
  const free = (square: Rect) =>
    !keepOut.some((k) => rectsOverlap(square, k)) &&
    parts.every(
      (p) =>
        !rectsOverlap(square, p.around) ||
        (!!p.host && square.x0 >= p.host.inner.x0 - EPS && square.y0 >= p.host.inner.y0 - EPS && square.x1 <= p.host.inner.x1 + EPS && square.y1 <= p.host.inner.y1 + EPS && !p.host.cut.some((c) => rectsOverlap(square, c))),
    );
  let best: { at: Point; d: number } | null = null;
  for (let x = edgeInset; x + size <= blank.width - edgeInset; x += step) {
    // Nothing this far right can be nearer than the best so far.
    if (best && x >= best.d) break;
    for (let y = edgeInset; y + size <= blank.height - edgeInset; y += step) {
      const d = Math.hypot(x, y);
      if (best && d >= best.d) break; // squares further back at this x are further away still
      if (!free({ x0: x, y0: y, x1: x + size, y1: y + size })) continue;
      best = { at: { x: x + size / 2, y: y + size / 2 }, d };
      break;
    }
  }
  if (!best) return null;
  return best.d > PROBE_NEAR
    ? { at: best.at, note: `${Math.round(best.at.x)} mm right and ${Math.round(best.at.y)} mm back from the front-left corner` }
    : { at: best.at };
}

/** How `planSetups` says no probe spot was found. */
const NO_PROBE_SPOT = 'There is no uncut spot on the blank for the probe plate.';
/** Whether a blank's setups found a place for the probe: when not, its front corner is kept clear of parts for it. */
export const probeOnBlank = (warnings: PlanWarning[]): boolean => !warnings.some((w) => w.message === NO_PROBE_SPOT);

export function planSetups(
  ops: Operation[],
  parts: Part[],
  blank: Blank,
  machine: MachineProfile,
  /** Each part's front-left corner on the blank, seen with the front face up (`chooseLayout`, `placeOn`). */
  placements: ReadonlyMap<Id, Point>,
  /** Ids of the parts that lie a quarter turn round; `parts` already has their sizes swapped. */
  turned: ReadonlySet<Id> = new Set(),
): { setups: Setup[]; warnings: PlanWarning[] } {
  const warnings: PlanWarning[] = [];
  const cnc = ops.filter(isCnc);
  if (parts.length === 0) return { setups: [], warnings };

  // Every part on the blank, with room to cut round it.
  const fits = parts.every((part) => {
    const at = placements.get(part.id);
    return !!at && at.x >= PART_ALLOWANCE - EPS && at.y >= PART_ALLOWANCE - EPS && at.x + part.size.width <= blank.width - PART_ALLOWANCE + EPS && at.y + part.size.height <= blank.height - PART_ALLOWANCE + EPS;
  });
  if (!fits) {
    warnings.push({ code: 'blankTooSmall', message: 'The blank is too small for these parts with room to cut around them.' });
  }
  const worked = facesWorked(ops, parts);
  const flip = [...worked.values()].some((faces) => faces.size === 2);
  // A blank longer than the cutting area is tiled where the machine can; not one that is flipped as well.
  const tiled = !flip && isTiled(blank, machine);
  if (!tiled && (blank.width > machine.cuttingArea.x.mm || blank.height > machine.cuttingArea.y.mm)) {
    warnings.push({
      code: 'outsideCuttingArea',
      message: flip && isTiled(blank, machine) ? `The blank is longer than the ${machine.name}'s cutting area and has work on both faces: it cannot be slid along and flipped as well.` : `The blank is larger than the ${machine.name}'s cutting area.`,
    });
  }
  const any = (face: 'A' | 'B') => [...worked.values()].some((faces) => faces.has(face));
  // Without a flip the blank shows its back only when nothing on it wants its front.
  const faces: ('A' | 'B')[] = flip ? ['B', 'A'] : [any('B') && !any('A') ? 'B' : 'A'];
  const pinInset = machine.nesting.pinInset;
  const pins: Point[] = flip
    ? [
        { x: blank.width / 2, y: pinInset },
        { x: blank.width / 2, y: blank.height - pinInset },
      ]
    : [];
  const pinR = pinHoleDiameter(machine) / 2 + PART_ALLOWANCE / 2;
  const pinRects = pins.map((p) => ({ x0: p.x - pinR, y0: p.y - pinR, x1: p.x + pinR, y1: p.y + pinR }));

  const setups = faces.map((faceUp, i): Setup => {
    const placed = parts.map((part) => {
      const front = placements.get(part.id) ?? { x: PART_ALLOWANCE, y: PART_ALLOWANCE };
      // Flipping left to right mirrors X across the blank; the pins sit on that axis. A blank that is not flipped
      // lies as it was laid out, from its front-left corner, whichever face its parts show.
      const origin = flip && faceUp === 'B' ? { x: blank.width - front.x - part.size.width, y: front.y } : { ...front };
      // On a blank that is not flipped, a part whose work is all on one face lies that face up.
      const own = worked.get(part.id);
      const up = !flip && own?.size === 1 ? [...own][0]! : faceUp;
      return { partId: part.id, origin, mirrored: up === 'B', size: part.size };
    });
    const upFace = new Map(placed.map((p) => [p.partId, p.mirrored ? 'B' : 'A']));
    /** True when the operation has a feature whose face is up on its part in this setup. */
    const cutsHere = (op: Operation) =>
      op.source.kind === 'features' &&
      op.source.refs.some((ref) => {
        const feature = parts.find((p) => p.id === ref.partId)?.features.find((f) => f.id === ref.featureId);
        return feature !== undefined && workFace(op, feature) === upFace.get(ref.partId);
      });
    const partRects = placed.map((p) =>
      insetRect({ x0: p.origin.x, y0: p.origin.y, x1: p.origin.x + p.size.width, y1: p.origin.y + p.size.height }, -PART_ALLOWANCE),
    );
    if (pinRects.some((pin) => partRects.some((part) => rectsOverlap(pin, part)))) {
      warnings.push({ code: 'blankTooSmall', message: 'There is no room for the flip pins clear of the parts.' });
    }
    const sized = new Map(parts.map((part) => [part.id, part]));
    const probeParts = placed.map((p, n): ProbePart => ({ around: partRects[n]!, host: probeHost(sized.get(p.partId)!, p.origin, turned.has(p.partId), p.mirrored, p.mirrored ? 'B' : 'A') }));
    const spot = probeSpot(machine, blank, pinRects, probeParts);
    if (!spot) {
      warnings.push({ code: 'blankTooSmall', message: NO_PROBE_SPOT });
    } else if (spot.note) {
      warnings.push({ code: 'probeSpotMoved', message: `Setup ${i + 1}: the probe spot is ${spot.note}.` });
    }
    const last = i === faces.length - 1;
    const here = cnc.filter((op) => {
      if (op.kind === 'cutout') return last;
      if (op.kind === 'pinHole') return i === 0;
      return cutsHere(op);
    });
    here.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    const half = machine.probe.edgeInset + machine.probe.clearSquare / 2;
    return {
      index: (i + 1) as 1 | 2,
      faceUp,
      flipBefore: i === 0 ? 'none' : { kind: 'sheetOnPins', direction: 'leftToRight' },
      operationKeys: here.map((op) => op.key),
      placements: placed.map(({ partId, origin, mirrored: m }) => ({ partId, origin, mirrored: m, turned: turned.has(partId) })),
      pinHoles: pins,
      probeSpot: spot ?? { at: { x: half, y: half } },
    };
  });
  if (!tiled) return { setups, warnings };

  // Tiled: the one setup becomes two on the same face. The first cuts the front of the
  // blank and drills two pairs of pin holes through its side waste into the spoilboard,
  // the pairs `shift` apart along Y. The sheet is then slid `shift` toward the front and
  // its rear pair of holes dropped onto pins in the front pair's sockets; the second
  // setup cuts the rest.
  const whole = setups[0]!;
  const reach = machine.cuttingArea.y.mm;
  const shift = Math.ceil((blank.height - reach + TILE_REACH_MARGIN) / 5) * 5;
  const sizeOf = new Map(parts.map((p) => [p.id, p.size]));
  const partRects = whole.placements.map((p) => {
    const size = sizeOf.get(p.partId)!;
    return insetRect({ x0: p.origin.x, y0: p.origin.y, x1: p.origin.x + size.width, y1: p.origin.y + size.height }, -PART_ALLOWANCE);
  });
  const left = Math.min(...partRects.map((r) => r.x0));
  const right = Math.max(...partRects.map((r) => r.x1));
  const pinXs = [left / 2, (right + blank.width) / 2];
  const front = pinXs.map((x) => ({ x, y: TILE_PIN_FROM_FRONT }));
  const rear = pinXs.map((x) => ({ x, y: TILE_PIN_FROM_FRONT + shift }));
  const tilePins = [...front, ...rear];
  const tilePinRects = tilePins.map((p) => ({ x0: p.x - pinR, y0: p.y - pinR, x1: p.x + pinR, y1: p.y + pinR }));
  const tileWarnings = warnings.filter((w) => w.code !== 'probeSpotMoved' && w.message !== NO_PROBE_SPOT);
  if (tilePinRects.some((pin) => pin.x0 < 0 || pin.x1 > blank.width || partRects.some((part) => rectsOverlap(pin, part)))) {
    tileWarnings.push({ code: 'blankTooSmall', message: 'There is no room at the sides of the blank for the pins it is slid along on.' });
  }
  if (TILE_PIN_FROM_FRONT + shift > reach - TILE_REACH_MARGIN) {
    tileWarnings.push({ code: 'outsideCuttingArea', message: `The blank is too long to be slid along on the ${machine.name}: its rear pin holes would be out of reach.` });
  }

  // The join: anywhere both set-ups reach, as near the middle of that as no hole is in the way.
  const [lo, hi] = [shift + TILE_REACH_MARGIN, reach - TILE_REACH_MARGIN];
  const laid = new Map(parts.map((p) => [p.id, p]));
  const yOf = (placement: Setup['placements'][number], p: Point) => placement.origin.y + (placement.turned ? p.x : p.y);
  /** What a feature takes up along the blank's Y. */
  const span = (placement: Setup['placements'][number], f: Feature): [Mm, Mm] | undefined => {
    if (f.kind === 'hole' || f.kind === 'cup') {
      const y = yOf(placement, f.center);
      return [y - f.diameter / 2, y + f.diameter / 2];
    }
    if (f.kind === 'dado') {
      const ys = f.outline.map((p) => yOf(placement, p));
      return [Math.min(...ys), Math.max(...ys)];
    }
    return undefined;
  };
  const holes = whole.placements.flatMap((placement) =>
    (laid.get(placement.partId)?.features ?? []).flatMap((f) => (f.kind === 'hole' || f.kind === 'cup' ? [span(placement, f)!] : [])),
  );
  const clear = (y: Mm) => holes.every(([y0, y1]) => y < y0 - TILE_CLEAR_OF_HOLE || y > y1 + TILE_CLEAR_OF_HOLE);
  const middle = (lo + hi) / 2;
  let join = middle;
  for (let d = 0; d <= (hi - lo) / 2; d += 1) {
    const found = [middle - d, middle + d].find(clear);
    if (found !== undefined) {
      join = found;
      break;
    }
  }

  const half = machine.probe.edgeInset + machine.probe.clearSquare / 2;
  /** The probe spot of a tile: on what the machine reaches of the sheet once it is slid `by`. */
  const spotFor = (by: Mm, index: number) => {
    const moved = (r: Rect): Rect => ({ ...r, y0: r.y0 - by, y1: r.y1 - by });
    const hosts = whole.placements.map((p, n): ProbePart => {
      const host = probeHost(laid.get(p.partId)!, p.origin, p.turned, p.mirrored, p.mirrored ? 'B' : 'A');
      return { around: moved(partRects[n]!), host: host && { inner: moved(host.inner), cut: host.cut.map(moved) } };
    });
    const spot = probeSpot(machine, { ...blank, height: Math.min(blank.height - by, reach) }, tilePinRects.map(moved), hosts);
    if (!spot) tileWarnings.push({ code: 'blankTooSmall', message: NO_PROBE_SPOT });
    else if (spot.note) tileWarnings.push({ code: 'probeSpotMoved', message: `Setup ${index}: the probe spot is ${spot.note}.` });
    return spot ?? { at: { x: half, y: half } };
  };
  /** The setup's rows that have something to cut in a band: every row but those whose holes and recesses all lie outside it. */
  const keysIn = (from: Mm, to: Mm, withPins: boolean) =>
    whole.operationKeys.filter((key) => {
      const op = cnc.find((o) => o.key === key)!;
      if (op.kind === 'pinHole') return withPins;
      if (op.source.kind !== 'features') return true;
      const spans = op.source.refs.flatMap((ref) => {
        const placement = whole.placements.find((p) => p.partId === ref.partId);
        const feature = placement && laid.get(ref.partId)?.features.find((f) => f.id === ref.featureId);
        return placement && feature ? [span(placement, feature)] : [];
      });
      return spans.some((s) => !s || (s[1] >= from - TILE_OVERLAP && s[0] <= to + TILE_OVERLAP));
    });
  return {
    setups: [
      { ...whole, index: 1, operationKeys: keysIn(0, join, true), pinHoles: tilePins, probeSpot: spotFor(0, 1), tile: { from: 0, to: join, shift: 0 } },
      {
        ...whole,
        index: 2,
        flipBefore: { kind: 'slideOnPins', distance: shift },
        operationKeys: keysIn(join, blank.height, false),
        pinHoles: [],
        probeSpot: spotFor(shift, 2),
        tile: { from: join, to: blank.height, shift },
      },
    ],
    warnings: tileWarnings,
  };
}
