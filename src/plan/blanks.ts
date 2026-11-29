/**
 * Which pieces of stock the CNC parts are cut from: the parts grouped by material, then packed as rectangles
 * onto as many blanks as they need. A blank is cut from the usual piece of stock, the smallest that works, or
 * is a piece of the user's own, whole (`PlanChoices.pieces`): the pieces of a material are filled one after
 * another. Each blank gets its own layout, setups and flip.
 *
 * Grain: the usual piece's grain is taken to run along its longer side; a piece of the user's own says which way
 * its grain runs. A part with grain lies with its grain along the piece's, which may mean a quarter turn on the
 * blank, and is never turned across it unless the user said it may lie either way. A part with no grain (MDF)
 * may be turned freely.
 */
import { baseId, cabinetIdOf } from '@/design/tags';
import { BATCH_KINDS, batchKindOf } from '@/job/batch';
import type { Id, MachineProfile, Mm, Operation, Part, PieceChoice, PlanChoices, PlannedBlank, Project, Shop } from '@/model';
import { nominalText } from '@/units';
import { heldBlanks, heldSize } from './held';
import { needsTiling } from './parts';
import { setPiece } from './pieces';
import { sheetBreakdown } from './sheets';
import { type BlankLayout, type LayoutAsk, LEAST_BORDER, borderOf, chooseLayout, layoutOn, needsFlip, planSetups, probeOnBlank } from './setups';

/** How the layout says its parts do not fit the sheet (`chooseLayout`): never passed on for a part on a blank of its own. */
const SHEET_TOO_SMALL = 'These parts do not fit on one piece of your stock';

type Size = { width: Mm; height: Mm };

/** One way of laying a set of parts on one blank. */
interface Fit {
  /** In job order, as designed. */
  parts: Part[];
  /** The same parts as they lie on the blank: a turned one has its width and height swapped. */
  laid: Part[];
  turned: Set<Id>;
  grainAxis?: 'x' | 'y';
  ops: Operation[];
  layout: BlankLayout;
  /** False when even this layout does not fit the piece; the blank then carries the warning. */
  fits: boolean;
  /** Set on a piece that goes on the machine whole: how much of its length the parts take, from its front. */
  used?: Mm;
  /** A piece of the user's own. */
  own?: boolean;
}

/** A blank's parts and layout, and which of its material's pieces it is. */
interface Bin {
  fit: Fit;
  index: number;
}

const turnedCopy = (part: Part): Part => ({ ...part, size: { ...part.size, width: part.size.height, height: part.size.width } });
const area = (part: Part) => part.size.width * part.size.height;

/**
 * The operations that touch these parts. The flip pin holes are among them only when
 * this blank is flipped: a blank with work on one face needs no pins.
 */
export function operationsFor(operations: Operation[], parts: Part[], tiled = false): Operation[] {
  const ids = new Set(parts.map((p) => p.id));
  const own = operations.filter((o) => o.source.kind === 'features' && o.source.refs.some((r) => ids.has(r.partId)));
  // A tiled blank is slid along on pins, as a flipped one is turned over on them.
  return tiled || needsFlip(own, parts) ? [...own, ...operations.filter((o) => o.kind === 'pinHole')] : own;
}

/**
 * Where the user's choices for a material's pieces are stored (`PlanChoices.pieces`): by the batch in hand, so
 * each batch has pieces of its own, and by material. Wooden handles are cut on blanks of their own.
 */
export const pieceKey = (plan: Pick<PlanChoices, 'batchId'>, materialId: Id, handles = false): string => `${plan.batchId ?? 'all'}|${materialId}${handles ? '|handles' : ''}`;

interface Group {
  key: string;
  /** Wooden handles are cut apart from the cabinet's parts: on blanks of their own, even of the same material. */
  handles: boolean;
  materialId: Id;
  thickness: Mm;
  grained: boolean;
  label: string;
  parts: Part[];
}

/**
 * The ways a set of parts may lie on a blank cut from the usual piece, most wanted first. Parts with grain lie
 * with it along the sheet's, one way or the other; parts with none are the layout's to turn, each on its own.
 */
function orientations(parts: Part[], grained: boolean, stock: Size, grain: 'long' | 'short' = 'long'): { turned: Set<Id>; grainAxis?: 'x' | 'y'; stock: Size; fixed: boolean }[] {
  if (grained) {
    const long = Math.max(stock.width, stock.height);
    const short = Math.min(stock.width, stock.height);
    const [along, across] = grain === 'long' ? [long, short] : [short, long];
    // The piece's grain along the machine's Y first (a 24 x 48 lies that way), then along X.
    return [
      { turned: acrossGrain(parts, 'y'), grainAxis: 'y', stock: { width: across, height: along }, fixed: true },
      { turned: acrossGrain(parts, 'x'), grainAxis: 'x', stock: { width: along, height: across }, fixed: true },
    ];
  }
  return [{ turned: new Set<Id>(), stock, fixed: false }];
}

/**
 * The ways the usual piece may lie on the machine whole: its longer side front to back first; with grain, as the
 * grain allows. None when the machine does not take it either way: the blank is then cut from it.
 */
function wholeWays(parts: Part[], grained: boolean, stock: Size, grain: 'long' | 'short', area: Size): { turned: Set<Id>; grainAxis?: 'x' | 'y'; stock: Size }[] {
  const long = Math.max(stock.width, stock.height);
  const short = Math.min(stock.width, stock.height);
  const ways = grained
    ? orientations(parts, true, stock, grain)
    : [{ turned: new Set<Id>(), stock: { width: short, height: long } }, ...(long - short > 1e-6 ? [{ turned: new Set<Id>(), stock: { width: long, height: short } }] : [])];
  const fitting = ways.filter((w) => w.stock.width <= area.width + 1e-6 && w.stock.height <= area.height + 1e-6);
  // Longer side front to back first.
  return fitting.sort((a, b) => b.stock.height - a.stock.height);
}

/** The parts that need a quarter turn for their grain to run along this axis of the machine. */
const acrossGrain = (parts: Part[], axis: 'x' | 'y') => new Set(parts.filter((p) => p.grain === (axis === 'y' ? 'width' : 'height')).map((p) => p.id));

/**
 * Which group a part is packed with (`PlanChoices.grouping`), as a number in the order the groups are cut: its
 * cabinet's place in the project, or its kind's. Nothing when the packing is the tightest.
 */
function groupRank(project: Project, parts: Part[]): ((part: Part) => number) | undefined {
  const grouping = project.plan.grouping;
  if (grouping === 'kind') return (part) => BATCH_KINDS.findIndex((k) => k.value === batchKindOf(part));
  if (grouping !== 'cabinet') return undefined;
  const owner = cabinetIdOf(project);
  // In the order the cabinets' parts come: a part of no cabinet goes last.
  const places = new Map<Id | undefined, number>();
  for (const part of parts) if (!places.has(owner(part.id))) places.set(owner(part.id), places.size);
  return (part) => places.get(owner(part.id)) ?? places.size;
}

/** The grouping and the packing, shared by the plan's blanks and by what a smaller border would save. `grouped`: false packs the tightest whatever the project says. */
function nester(project: Project, shop: Shop, machine: MachineProfile, operations: Operation[], parts: Part[], stock: Size, grouped = true) {
  const order = new Map(parts.map((p, i) => [p.id, i]));
  const rank = grouped ? groupRank(project, parts) : undefined;
  const inOrder = (list: Part[]) => [...list].sort((a, b) => order.get(a.id)! - order.get(b.id)!);

  const groups: Group[] = [];
  for (const part of parts) {
    const handles = part.role === 'handle';
    let group = groups.find((g) => g.materialId === part.materialId && g.handles === handles);
    if (!group) {
      const material = shop.materials.find((m) => m.id === part.materialId);
      if (!material) throw new Error(`Material not found: ${part.materialId}`);
      group = {
        key: pieceKey(project.plan, material.id, handles),
        handles,
        materialId: material.id,
        thickness: material.measuredThickness.mm,
        grained: material.hasGrain,
        label: `${nominalText(material.nominalThickness)} ${material.name}${handles ? ', handles' : ''}`,
        parts: [],
      };
      groups.push(group);
    }
    group.parts.push(part);
  }

  const cutting = { width: machine.cuttingArea.x.mm, height: machine.cuttingArea.y.mm, tileLength: machine.tiling?.maxLength.mm };
  const usualGrain = project.plan.blank.grain ?? 'long';
  /** A part with grain that the user said may lie either way. */
  const anyGrain = (part: Part) => !!project.plan.parts?.[baseId(part.id)]?.anyGrain;

  const fitOn = (group: Group, list: Part[], piece: PieceChoice, force = false, quick = false): Fit | null => {
    const set = inOrder(list);
    // One part too long for the cutting area has a blank of its own, cut in two set-ups along Y.
    const tile = set.length === 1 && needsTiling(set[0]!, cutting);
    const ops = operationsFor(operations, set, tile);
    const border = piece.border?.mm;
    // What the layout may turn: everything of a material with no grain, and of one with grain what the user said.
    const free: true | Set<Id> = group.grained ? new Set(set.filter(anyGrain).map((p) => p.id)) : true;
    const total = set.reduce((sum, p) => sum + area(p), 0);
    // Turned for its grain and by the layout: a part turned twice lies as designed.
    const lie = (forGrain: Set<Id>, found: BlankLayout) => {
      const turned = new Set([...forGrain].filter((id) => !found.turned.has(id)).concat([...found.turned].filter((id) => !forGrain.has(id))));
      return { turned, laid: set.map((p) => (turned.has(p.id) ? turnedCopy(p) : p)) };
    };
    // The probe plate sits by the front-left corner, on the waste or on a part with room for it. Where it has no
    // place (`none`), or only one far from the corner (`far`: a piece with waste behind its parts), the layout is
    // tried again with the corner kept clear of parts.
    const probed = (forGrain: Set<Id>, layout: BlankLayout): 'near' | 'far' | 'none' => {
      const tried = lie(forGrain, layout);
      const warnings = planSetups(ops, tried.laid, { ...layout.blank, thickness: group.thickness }, machine, layout.placements, tried.turned).warnings;
      return !probeOnBlank(warnings) ? 'none' : warnings.some((w) => w.code === 'probeSpotMoved') ? 'far' : 'near';
    };
    /** A piece that goes on whole: laid out, and again with the corner kept for the probe where that is needed and fits. */
    const onPiece = (asLaid: Part[], forGrain: Set<Id>, size: Size, ask: LayoutAsk) => {
      const found = layoutOn(ops, asLaid, size, machine, ask);
      const probe = found.fits ? probed(forGrain, found.layout) : 'near';
      if (probe === 'near') return found;
      const cornered = layoutOn(ops, asLaid, size, machine, { ...ask, probeCorner: true });
      return cornered.fits || probe === 'none' ? cornered : found;
    };

    if (piece.size) {
      // A piece of the user's own, as it lies on the machine: its grain along the axis it says.
      const size = { width: piece.size.width.mm, height: piece.size.height.mm };
      if (total > size.width * size.height && !force) return null;
      const grainAxis = group.grained ? (piece.grain ?? (size.height >= size.width ? 'y' : 'x')) : undefined;
      const forGrain = grainAxis ? acrossGrain(set, grainAxis) : new Set<Id>();
      const asLaid = set.map((p) => (forGrain.has(p.id) ? turnedCopy(p) : p));
      const found = onPiece(asLaid, forGrain, size, { free, quick, border, tile });
      if (!found.fits && !force) return null;
      return { parts: set, ...lie(forGrain, found.layout), ...(grainAxis ? { grainAxis } : {}), ops, layout: found.layout, fits: found.fits, used: found.used, own: true };
    }

    // Quick no: more part than sheet.
    const tooMuch = total > stock.width * stock.height;
    // The usual piece goes on the machine whole, where the machine takes it: what is behind the parts is left over.
    const wholes = tile ? [] : wholeWays(set, group.grained, stock, usualGrain, cutting);
    if (wholes.length) {
      for (const way of tooMuch ? [] : wholes) {
        const asLaid = set.map((p) => (way.turned.has(p.id) ? turnedCopy(p) : p));
        const found = onPiece(asLaid, way.turned, way.stock, { free, quick, border });
        if (found.fits) return { parts: set, ...lie(way.turned, found.layout), ...(way.grainAxis ? { grainAxis: way.grainAxis } : {}), ops, layout: found.layout, fits: true, used: found.used };
      }
      // What does not fit it gets, when forced, a blank as big as it needs: below.
      if (!force) return null;
    }

    let first: Fit | null = null;
    for (const way of orientations(set, group.grained, stock, usualGrain)) {
      if (tooMuch && !force) break;
      const asLaid = set.map((p) => (way.turned.has(p.id) ? turnedCopy(p) : p));
      const ask = { stock: way.stock, fixed: way.fixed, tile, free, quick, border };
      let layout = chooseLayout(ops, asLaid, machine, ask);
      const probe = probed(way.turned, layout);
      if (probe !== 'near') {
        const cornered = chooseLayout(ops, asLaid, machine, { ...ask, probeCorner: true });
        if (probe === 'none' || !cornered.warnings.some((w) => w.code === 'stockTooSmall')) layout = cornered;
      }
      const fits = !layout.warnings.some((w) => w.code === 'stockTooSmall');
      const fit: Fit = { parts: set, ...lie(way.turned, layout), ...(way.grainAxis ? { grainAxis: way.grainAxis } : {}), ops, layout, fits };
      if (fits) return fit;
      first ??= fit;
      if (tooMuch) break;
    }
    return force ? first : null;
  };

  /**
   * All on the first piece if they fit; otherwise the pieces are filled one after another, each with the biggest
   * parts left that fit it. `pieces` are the user's choices for this material, in order. `countOnly`: quick
   * layouts all through, for asking how many pieces a set of choices takes.
   */
  const nest = (
    group: Group,
    pieces: (PieceChoice | undefined)[],
    countOnly = false,
    /** The parts to lay out, and the pieces already taken (by blanks whose layout is held): the rest of the group's. */
    list: Part[] = group.parts,
    taken: ReadonlySet<number> = new Set(),
  ): { bins: Bin[]; unused: number[] } => {
    const pieceAt = (index: number): PieceChoice => pieces[index] ?? {};
    const free = (from: number) => {
      let index = from;
      while (taken.has(index)) index++;
      return index;
    };
    if (!list.length) return { bins: [], unused: [] };
    const whole = fitOn(group, list, pieceAt(free(0)), false, countOnly);
    if (whole) return { bins: [{ fit: whole, index: free(0) }], unused: [] };
    const left = [...list].sort((a, b) => area(b) - area(a) || order.get(a.id)! - order.get(b.id)!);
    const bins: Bin[] = [];
    const unused: number[] = [];
    for (let index = free(0); left.length > 0; index = free(index + 1)) {
      const piece = pieceAt(index);
      let fit: Fit | null = null;
      // Group by group where the parts are kept together: the next group comes onto this piece only once the one
      // before it is all placed, so a group starts where the last ended and none is scattered ahead of its turn.
      for (;;) {
        const turn = rank ? Math.min(...left.map(rank)) : undefined;
        for (const part of left.filter((p) => !rank || rank(p) === turn)) {
          const grown = fitOn(group, [...(fit?.parts ?? []), part], piece, false, true);
          if (!grown) continue;
          fit = grown;
          left.splice(left.indexOf(part), 1);
        }
        if (!rank || !left.length || left.some((p) => rank(p) === turn)) break;
      }
      if (!fit) {
        // A piece of the user's own that none of what is left fits is passed over, and said.
        if (piece.size) {
          unused.push(index);
          continue;
        }
        // A part too big for the usual piece gets a blank of its own, as big as it needs: the material is bought
        // to suit, whatever sheet is on hand. Only what the machine cannot cut is said.
        const alone = fitOn(group, [left.shift()!], piece, true)!;
        fit = { ...alone, layout: { ...alone.layout, warnings: alone.layout.warnings.filter((w) => !(w.code === 'stockTooSmall' && w.message.startsWith(SHEET_TOO_SMALL))) } };
      }
      bins.push({ fit, index });
    }
    if (countOnly) return { bins, unused };
    // Each blank's parts are settled: laid out again with every order tried, for the smallest blank.
    const settled = bins.map((bin) => (bin.fit.fits && bin.fit.parts.length > 1 ? { ...bin, fit: fitOn(group, bin.fit.parts, pieceAt(bin.index)) ?? bin.fit } : bin));
    // In job order, where the user chose nothing; where a piece was chosen, in the order of the pieces.
    const chosen = !!rank || taken.size > 0 || pieces.some((p) => p && (p.size || p.border));
    return { bins: chosen ? settled : settled.sort((a, b) => order.get(a.fit.parts[0]!.id)! - order.get(b.fit.parts[0]!.id)!), unused };
  };

  return { groups, nest, inOrder, cutting, fitOn };
}

/** What `planBlanks` gives: the blanks, the user's own pieces left unused, and how the held layout stands. */
export interface BlankPlan {
  blanks: PlannedBlank[];
  unusedPieces: { key: string; index: number; label: string }[];
  held?: { cut: number; waiting: number; stale: string[] };
}

/**
 * Plans the blanks for the parts the CNC cuts out. `operations` are the job's; each
 * blank's setups take the ones that touch its parts.
 *
 * Where the job's layout is held (`PlanChoices.held`: some blank is marked cut), a held blank is as it was: its
 * size and each part where it lay. A cut blank keeps every part that is still in the job, whatever has changed
 * in it; one not yet cut lets go of a part whose size has changed. Parts on no held blank are laid out afresh on
 * the pieces after, and said (`stale`): the user repacks what is left when that suits.
 */
export function planBlanks(project: Project, shop: Shop, machine: MachineProfile, operations: Operation[], parts: Part[], stock: Size): BlankPlan {
  const { groups, nest, inOrder, cutting } = nester(project, shop, machine, operations, parts, stock);
  const held = heldBlanks(project.plan);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const stale: string[] = [];
  let gone = 0;
  const blanks: PlannedBlank[] = [];
  const unusedPieces: { key: string; index: number; label: string }[] = [];
  for (const group of groups) {
    type Entry = Omit<PlannedBlank, 'id' | 'index' | 'label'>;
    const entries: Entry[] = [];
    const placed = new Set<Id>();
    const known = new Set<Id>();
    for (const h of held.filter((x) => x.key === group.key)) {
      const kept = h.parts.filter((hp) => {
        known.add(hp.id);
        const part = byId.get(hp.id);
        if (!part) gone++;
        else if (!h.cut && (heldSize(part).width !== hp.size.width || heldSize(part).height !== hp.size.height)) {
          stale.push(`${part.name} has changed size since the layout was kept: it is on a blank of its own.`);
        } else return true;
        return false;
      });
      if (!kept.length) continue;
      for (const hp of kept) placed.add(hp.id);
      const set = inOrder(kept.map((hp) => byId.get(hp.id)!));
      const turned = new Set(kept.filter((hp) => hp.turned).map((hp) => hp.id));
      const laid = set.map((p) => (turned.has(p.id) ? turnedCopy(p) : p));
      const ops = operationsFor(operations, set, set.length === 1 && needsTiling(set[0]!, cutting));
      const size = { ...h.size, thickness: group.thickness };
      const planned = planSetups(ops, laid, size, machine, new Map(kept.map((hp) => [hp.id, hp.at])), turned);
      entries.push({
        materialId: group.materialId,
        size,
        minimum: { ...h.minimum },
        ...(h.whole ? { whole: true } : {}),
        edgeMargin: h.edgeMargin,
        piece: { key: group.key, index: h.index, own: h.own },
        held: h.cut ? { cut: h.cut } : {},
        ...(h.grainAxis ? { grainAxis: h.grainAxis } : {}),
        partIds: set.map((p) => p.id),
        setups: planned.setups,
        warnings: planned.warnings,
      });
    }
    const rest = group.parts.filter((p) => !placed.has(p.id));
    const added = rest.filter((p) => !known.has(p.id)).length;
    if (entries.length && added) stale.push(`${group.label}: ${added === 1 ? 'a part is' : `${added} parts are`} new since the layout was kept, on ${added === 1 ? 'a blank of its own' : 'blanks of their own'}.`);
    const { bins, unused } = nest(group, project.plan.pieces?.[group.key] ?? [], false, rest, new Set(entries.map((e) => e.piece.index)));
    for (const index of unused) unusedPieces.push({ key: group.key, index, label: group.label });
    for (const { fit, index: pieceIndex } of bins) {
      const whole = fit.used !== undefined;
      const size = { ...fit.layout.blank, thickness: group.thickness };
      const planned = planSetups(fit.ops, fit.laid, size, machine, fit.layout.placements, fit.turned);
      entries.push({
        materialId: group.materialId,
        size,
        minimum: whole ? { width: size.width, height: fit.used! } : fit.layout.blank,
        ...(whole ? { whole } : {}),
        edgeMargin: fit.layout.edgeMargin,
        piece: { key: group.key, index: pieceIndex, own: !!fit.own },
        ...(fit.grainAxis ? { grainAxis: fit.grainAxis } : {}),
        partIds: fit.parts.map((p) => p.id),
        setups: planned.setups,
        warnings: [...fit.layout.warnings, ...planned.warnings],
      });
    }
    // With a held layout the blanks are in the order of their pieces, the held ones where they were.
    if (placed.size) entries.sort((a, b) => a.piece.index - b.piece.index);
    entries.forEach((entry, i) => {
      const index = blanks.length + 1;
      blanks.push({ id: `blank-${index}`, index, label: entries.length > 1 ? `${group.label}, ${i + 1} of ${entries.length}` : group.label, ...entry });
    });
  }
  if (!held.length) return { blanks, unusedPieces };
  if (gone) stale.push(gone === 1 ? 'A part of the kept layout is no longer in the job.' : `${gone} parts of the kept layout are no longer in the job.`);
  const kept = blanks.filter((b) => b.held);
  return { blanks, unusedPieces, held: { cut: kept.filter((b) => b.held!.cut).length, waiting: kept.filter((b) => !b.held!.cut).length, stale } };
}

/** What a smaller border would save: these pieces of a material with it, and the parts are on fewer, or on none bigger than the usual piece. */
export interface BorderOffer {
  key: string;
  label: string;
  /** The border to give them, mm: the widest that saves it. */
  border: Mm;
  /** Which of the material's pieces get it (`PlanChoices.pieces[key]`): those with no border of their own. */
  indices: number[];
  /** How many pieces the parts take now, and with it. */
  from: number;
  to: number;
  /** How many of them are bigger than the usual piece now, and with it. */
  biggerFrom: number;
  biggerTo: number;
}

/** In half millimetres, as a border is offered. */
const BORDER_STEP: Mm = 0.5;

/**
 * Whether a border smaller than the machine's (edge clamps in place of screws) would put a material's parts on
 * fewer pieces, or keep a part within the usual piece that is too wide for it with the border: the widest border
 * that does, in half millimetres down to the least the cut needs. Pieces the user gave a border or a size of
 * their own keep it. Only asked on Plan: it packs each such material a few times over.
 */
export function borderOffers(project: Project, shop: Shop, machine: MachineProfile, operations: Operation[], parts: Part[], stock: Size, blanks: PlannedBlank[]): BorderOffer[] {
  const usual = borderOf(machine);
  const steps = Math.floor((usual - LEAST_BORDER) / BORDER_STEP + 1e-6);
  // None while a layout is held: its blanks do not move until a repack.
  if (steps < 1 || heldBlanks(project.plan).length) return [];
  const { groups, nest } = nester(project, shop, machine, operations, parts, stock);
  const within = (b: Size) => (b.width <= stock.width + 1e-6 && b.height <= stock.height + 1e-6) || (b.width <= stock.height + 1e-6 && b.height <= stock.width + 1e-6);
  const offers: BorderOffer[] = [];
  for (const group of groups) {
    const mine = blanks.filter((b) => b.piece.key === group.key);
    const from = mine.length;
    const biggerFrom = mine.filter((b) => !b.piece.own && !within(b.size)).length;
    if (from < 2 && biggerFrom === 0) continue;
    const chosen = project.plan.pieces?.[group.key] ?? [];
    const open = Array.from({ length: from }, (_, i) => i).filter((i) => !chosen[i]?.border && !chosen[i]?.size);
    if (!open.length) continue;
    /** With the border `step` half millimetres under the usual one: how many pieces, and how many of them too big. */
    const trial = (step: number) => {
      const border = { mm: usual - step * BORDER_STEP, unit: 'mm' as const };
      const pieces = Array.from({ length: Math.max(from, chosen.length) }, (_, i): PieceChoice => ({ ...chosen[i], ...(open.includes(i) ? { border } : {}) }));
      const bins = nest(group, pieces, true).bins;
      return { to: bins.length, biggerTo: bins.filter((b) => !b.fit.own && !within(b.fit.layout.blank)).length };
    };
    const better = (t: { to: number; biggerTo: number }) => t.to < from || (t.to === from && t.biggerTo < biggerFrom);
    // Between a step that saves nothing (lo: the usual border) and one that does (hi).
    let hi = steps;
    let best = trial(hi);
    if (!better(best)) continue;
    let lo = 0;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const t = trial(mid);
      if (better(t)) [hi, best] = [mid, t];
      else lo = mid;
    }
    offers.push({ key: group.key, label: group.label, border: usual - hi * BORDER_STEP, indices: open.filter((i) => i < best.to), from, biggerFrom, ...best });
  }
  return offers;
}

/** Takes an offer: the pieces it names get its border. */
export function takeBorderOffer(plan: PlanChoices, offer: BorderOffer): void {
  for (const index of offer.indices) setPiece(plan, offer.key, index, (piece) => (piece.border = { mm: offer.border, unit: 'mm' }));
}

/** A leftover that would take a blank's parts: that blank can be cut from it, and its own piece not bought. */
export interface LeftoverOffer {
  /** The blank whose parts fit the leftover, and where its piece is stored. */
  blankId: string;
  blankIndex: number;
  key: string;
  index: number;
  /** The leftover as it would lie on the machine, and the axis its grain runs along where the material has one. */
  size: Size;
  grain?: 'x' | 'y';
  /** The bought sheet it is a strip of, by its number among the material's sheets once this blank's own piece is not cut from them. */
  sheet: number;
  label: string;
}

/**
 * For each blank that is the usual piece: whether its parts would all go on a strip left of the bought sheets
 * once the other blanks' pieces are cut from them, and a sheet (or a piece bought on its own) is saved by it.
 * (What is behind another blank's parts is not looked at: the parts are already put there where they fit.) The
 * smallest strip that takes them is offered; one offer a blank at most. None while a layout is held. Only asked
 * on Plan.
 */
export function leftoverOffers(
  project: Project,
  shop: Shop,
  machine: MachineProfile,
  operations: Operation[],
  parts: Part[],
  stock: Size,
  blanks: PlannedBlank[],
  kerf: Mm,
): LeftoverOffer[] {
  if (heldBlanks(project.plan).length) return [];
  const { groups, fitOn } = nester(project, shop, machine, operations, parts, stock);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const area = { width: machine.cuttingArea.x.mm, height: machine.cuttingArea.y.mm };
  const offers: LeftoverOffer[] = [];
  for (const group of groups) {
    const mine = blanks.filter((b) => b.piece.key === group.key);
    // With one blank there is no other piece for a strip to be left beside.
    if (mine.length < 2) continue;
    const now = sheetBreakdown(mine, shop.materials, kerf, (x) => !!x.piece.leftover)[0];
    for (const b of mine) {
      if (b.piece.own || b.held) continue;
      const list = b.partIds.map((id) => byId.get(id)!).filter(Boolean);
      const border = project.plan.pieces?.[group.key]?.[b.piece.index]?.border;
      // The sheets as they are cut without this blank's own piece.
      const without = sheetBreakdown(mine, shop.materials, kerf, (x) => !!x.piece.leftover || x.id === b.id)[0];
      // Worth it only where a sheet fewer is bought, or this blank's piece is one bought on its own.
      if (!now || !without || !(without.sheets.length < now.sheets.length || now.loose.includes(b.id))) continue;
      const strips = (without?.sheets ?? []).flatMap((sheet, n) =>
        sheet.left.flatMap((strip) => {
          // Laid on the machine the way it takes it: a sheet's grain runs along its length.
          const upright = strip.size.width <= area.width + 1e-6 && strip.size.height <= area.height + 1e-6;
          const size = upright ? strip.size : { width: strip.size.height, height: strip.size.width };
          if (size.width > area.width + 1e-6 || size.height > area.height + 1e-6) return [];
          return [{ size, ...(group.grained ? { grain: upright ? ('y' as const) : ('x' as const) } : {}), sheet: n + 1 }];
        }),
      );
      strips.sort((x, y) => x.size.width * x.size.height - y.size.width * y.size.height);
      const found = strips.find((strip) => {
        const piece: PieceChoice = { size: { width: { mm: strip.size.width, unit: 'in' }, height: { mm: strip.size.height, unit: 'in' } }, ...(strip.grain ? { grain: strip.grain } : {}), ...(border ? { border } : {}) };
        return !!fitOn(group, list, piece, false, true);
      });
      if (found) offers.push({ blankId: b.id, blankIndex: b.index, key: group.key, index: b.piece.index, label: b.label, ...found });
    }
  }
  return offers;
}

/** Takes a leftover: the blank is a piece of the user's own of its size, marked as not bought. */
export function takeLeftoverOffer(plan: PlanChoices, offer: LeftoverOffer): void {
  setPiece(plan, offer.key, offer.index, (piece) => {
    piece.size = { width: { mm: offer.size.width, unit: 'in' }, height: { mm: offer.size.height, unit: 'in' } };
    if (offer.grain) piece.grain = offer.grain;
    else delete piece.grain;
    piece.leftover = true;
  });
}

/**
 * What keeping the parts in groups costs: how many pieces of stock the job takes as it is packed, and how many
 * the tightest packing would take. Nothing when the packing is the tightest, or a layout is held. Only asked on Plan.
 */
export function groupingCost(project: Project, shop: Shop, machine: MachineProfile, operations: Operation[], parts: Part[], stock: Size, blanks: PlannedBlank[]): { grouped: number; tightest: number } | undefined {
  if (!project.plan.grouping || heldBlanks(project.plan).length) return undefined;
  const { groups, nest } = nester(project, shop, machine, operations, parts, stock, false);
  // Packed in full, as the plan's own blanks are: a quick count can come out a piece over.
  const tightest = groups.reduce((sum, group) => sum + nest(group, project.plan.pieces?.[group.key] ?? []).bins.length, 0);
  return { grouped: blanks.length, tightest };
}
