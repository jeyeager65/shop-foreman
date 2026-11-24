/**
 * A carrier board for the table saw: a board that rides against the rip fence and carries the work past the
 * blade, for a cut at an exact place on a piece with no straight edge to run on, or one that must not be marked.
 *
 * The board's own edge is the cut line. It is cut a little over, and its first pass over the saw trims that edge
 * at the blade's tilt; the fence then stays where it is, and whatever overhangs the edge is cut off. The work is
 * moved, not the fence: it rests against two stops behind it, each a screw that turns in or out, and is held by two
 * toggle clamps that lie along the cut, one at each end of the work, reaching in over it.
 *
 * The CNC cuts the board out and drills the pilot holes for the clamps and the stops, so the stops are parallel to
 * the edge. A piece cut on all four sides is turned a quarter for its ends, and the board has holes for both ways
 * round. In the part, x runs along the cut and y back from the cut edge toward the fence. Every size that is not
 * the work's or the clamp's is a first guess (tune me).
 */
import type { Feature, Id, Mm, Part, Point, Vec3 } from '@/model';

export const CARRIER = {
  /** The board is cut this much over at its cut edge: the saw trims it off on the first pass. */
  trim: 6,
  /** A clamp presses this far in from the end of the work. */
  press: 30,
  /** Board beyond a clamp's handle at each end, and the least board at an end whatever the clamp. */
  spare: 5,
  leadMin: 75,
  /** A stop: its two screws this far apart, along the cut; their line this far behind the work's back edge. */
  stop: { between: 24, behind: 22 },
  /** Board behind the stops' screws. */
  behindStops: 28,
  /** The stops stand this share of the work's length in from each of its ends. */
  stopsIn: 0.2,
  /** The least stock: thinner, a screw has too little to hold in. */
  minThickness: 12,
  /** A pilot hole stops this far short of the board's underside, and is no deeper than this. */
  pilot: { floor: 3, deepest: 12 },
  /** The least work along the cut: two clamps reach in over it. */
  minAlong: 120,
};

/** A horizontal toggle clamp, from its base: what the board's holes go by. */
export interface CarrierClamp {
  /** Between its screw holes along the clamp, and across it. */
  holesAlong: Mm;
  holesAcross: Mm;
  /** From the middle of its base forward to the spindle that presses, and back to the end of its handle. */
  reach: Mm;
  handle: Mm;
  /** Its base across, for the room it needs beside the blade. */
  baseWidth: Mm;
  /** How high it stands, handle and all. */
  height: Mm;
}

export interface CarrierBoard {
  /** The work: its edge to be cut, along the cut, and how far it reaches back from that edge. */
  along: Mm;
  back: Mm;
  /** Holes too for the work turned a quarter, its other edges cut. */
  turned: boolean;
  clamp: CarrierClamp;
  /** The middle of a clamp's base, back from the cut edge. */
  clampBack: Mm;
  /** The pilot holes, for the clamps' and the stops' screws. */
  pilot: Mm;
}

/** One way round the work lies on the board: its size, and where its clamps and stops go. */
export interface CarrierSetup {
  along: Mm;
  back: Mm;
  /** The middles of the two clamps' bases, and of the two stops' pairs of screws. */
  clamps: Point[];
  stops: Point[];
}

/** The board at each end of the longest work: room for a clamp's base and its handle. */
export const carrierLead = (c: CarrierBoard): Mm => Math.max(CARRIER.leadMin, c.clamp.reach - CARRIER.press + c.clamp.handle + CARRIER.spare);

/** The ways round the work lies: as typed, and turned a quarter where that differs. */
export function carrierSetups(c: CarrierBoard): CarrierSetup[] {
  const lead = carrierLead(c);
  const out = c.clamp.reach - CARRIER.press;
  const y = CARRIER.trim + c.clampBack;
  const sizes = c.turned && Math.abs(c.along - c.back) > 1e-6 ? [[c.along, c.back], [c.back, c.along]] : [[c.along, c.back]];
  // Every way round starts at the same end of the board, so one clamp stays where it is.
  return sizes.map(([along, back]) => ({
    along: along!,
    back: back!,
    clamps: [
      { x: lead - out, y },
      { x: lead + along! + out, y },
    ],
    stops: [CARRIER.stopsIn, 1 - CARRIER.stopsIn].map((share) => ({ x: lead + share * along!, y: CARRIER.trim + back! + CARRIER.stop.behind })),
  }));
}

/** The board as it is cut on the CNC, its cut edge still over by the trim. */
export function carrierSize(c: CarrierBoard): { length: Mm; width: Mm } {
  const setups = carrierSetups(c);
  return {
    length: Math.max(...setups.map((s) => s.along)) + 2 * carrierLead(c),
    width: CARRIER.trim + Math.max(...setups.map((s) => s.back)) + CARRIER.stop.behind + CARRIER.behindStops,
  };
}

/** Why this board cannot be made; empty when it can. `thickness` is its stock's. */
export function carrierProblems(c: CarrierBoard, thickness: Mm): string[] {
  if (!(thickness > 0)) return ["Choose the board's material."];
  const found: string[] = [];
  const k = c.clamp;
  if (![c.along, c.back, c.clampBack, c.pilot, k.holesAlong, k.holesAcross, k.reach, k.handle, k.baseWidth, k.height].every((v) => v > 0)) return ['Every size must be more than 0.'];
  if (thickness < CARRIER.minThickness) found.push(`The board wants stock ${CARRIER.minThickness} mm thick or more, for the screws to hold in.`);
  const shortest = Math.min(c.along, c.turned ? c.back : c.along);
  if (shortest < CARRIER.minAlong) found.push(`The work is too short along the cut for two clamps to reach in over it: ${CARRIER.minAlong} mm at least${c.turned ? ', either way round' : ''}.`);
  if (k.reach <= CARRIER.press) found.push('The clamp reaches too little: its spindle would be over its own base.');
  if (c.clampBack - k.baseWidth / 2 < 20) found.push("The clamps are too near the cut edge: keep the near edge of a clamp's base 20 mm back from it at least.");
  const nearest = Math.min(c.back, c.turned ? c.along : c.back);
  if (nearest < c.clampBack + 15) found.push(`The work does not reach back under the clamps${c.turned && c.back >= c.clampBack + 15 ? ' when it is turned' : ''}: it must reach ${Math.ceil(c.clampBack + 15)} mm back from the cut at least, or the clamps stand nearer the edge.`);
  if (k.holesAlong < c.pilot + 4 || k.holesAcross < c.pilot + 4) found.push("The clamp's holes are too close together for that pilot hole.");
  return found;
}

const OWNER = 'carrier-board';
const RIGHT: Vec3 = [1, 0, 0];
const BACK: Vec3 = [0, 0, -1];

/** How deep the pilot holes are drilled: not through the board. */
export const carrierPilotDepth = (thickness: Mm): Mm => Math.min(CARRIER.pilot.deepest, thickness - CARRIER.pilot.floor);

/** The board: one part, its outline and its pilot holes, lying flat with its drilled face up. */
export function carrierParts(c: CarrierBoard, materialId: Id, thickness: Mm): Part[] {
  const { length, width } = carrierSize(c);
  const depth = carrierPilotDepth(thickness);
  const at = new Map<string, Point>();
  const add = (p: Point) => at.set(`${p.x.toFixed(2)},${p.y.toFixed(2)}`, p);
  for (const s of carrierSetups(c)) {
    for (const m of s.clamps) for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) add({ x: m.x + dx * c.clamp.holesAlong, y: m.y + dy * c.clamp.holesAcross });
    for (const m of s.stops) for (const dx of [-0.5, 0.5]) add({ x: m.x + dx * CARRIER.stop.between, y: m.y });
  }
  const holes: Feature[] = [...at.values()].map((center, i) => ({ id: `pilot-${i + 1}`, kind: 'hole', face: 'A', center, diameter: c.pilot, depth }));
  const outline: Point[] = [
    { x: 0, y: 0 },
    { x: length, y: 0 },
    { x: length, y: width },
    { x: 0, y: width },
  ];
  return [
    {
      id: `${OWNER}/board`,
      designObjectId: OWNER,
      name: 'Carrier board',
      materialId,
      size: { width: length, height: width, thickness },
      features: [{ id: 'cutout', kind: 'cutout', face: 'A', outline }, ...holes],
      // A plain board of no cabinet: the planner treats it as it does any part with a role.
      role: 'pullOut',
      placement: { origin: [0, thickness, 0], xAxis: RIGHT, yAxis: BACK },
    },
  ];
}

/** Which way the saw's blade tilts, seen from where the saw is fed, its rip fence on the right. */
export type BladeTilt = 'right' | 'left';

/** The board in words, for its page. `len` writes a length in the shop's units. */
export function carrierNotes(c: CarrierBoard, thickness: Mm, tilt: BladeTilt, len: (mm: Mm) => string): string[] {
  const { length, width } = carrierSize(c);
  const setups = carrierSetups(c);
  const depth = carrierPilotDepth(thickness);
  const holes = carrierParts(c, '', thickness)[0]!.features.length - 1;
  const ways = setups.map((s) => `${len(s.along)} along the cut and ${len(s.back)} back from it`).join(', or ');
  return [
    `The board is ${len(length)} long and ${len(width)} wide as the CNC cuts it, ${len(CARRIER.trim)} over at its cut edge. It carries work ${ways}.`,
    `${holes} pilot holes, ${len(c.pilot)} across and ${len(depth)} deep, in its upper face: four for each place a clamp stands, two for each stop. The long edge with a row of holes ${len(CARRIER.trim + c.clampBack - c.clamp.holesAcross / 2)} from it is the cut edge; the opposite one rides the fence.${setups.length > 1 ? ' One clamp stays where it is for both ways round; the other and the two stops move.' : ''}`,
    `First pass: with the blade at the angle of the cut and no work on the board, set the rip fence so the blade takes ${len(CARRIER.trim)} or so off the cut edge, and run the board through. Lock the fence and leave it: that edge is now where the blade cuts, at this angle. For another angle, trim it again.`,
    'The work lies against the two stops with the edge to be cut hanging over the cut edge. Whatever hangs over is cut off, and the cut meets the underside of the work exactly at the top of the cut edge. To take a little more, turn both stops\' screws out alike (an M6 screw moves 1 mm a turn); one alone changes the angle of the cut across the work.',
    tilt === 'right'
      ? 'The blade tilts toward the fence, over the board, so the upper face of the work comes out the smaller: a pattern that needs draft, or anything whose show face is to be the small one, goes face up. Check the tilt at the saw before the first cut.'
      : 'The blade tilts away from the fence, so the upper face of the work comes out the larger: a pattern that needs draft, or anything whose show face is to be the small one, goes face down. Check the tilt at the saw before the first cut.',
    `The clamps lie along the cut, one at each end of the work, reaching ${len(CARRIER.press)} in over it, the middle of each base ${len(c.clampBack)} back from the cut edge. Put a thin board under their feet where the face must not be marked, and set the spindles to the stack. Before a cut, with the saw off and the blade at its height and angle, slide the board past: nothing of a clamp, ${len(c.clamp.height)} high, may be in the blade's way${tilt === 'right' ? ', and it leans toward them' : ''}.`,
    'Keep the blade only just higher than the work, and hands on the board, not the work. The offcut falls free on the open side of the blade.',
  ];
}
