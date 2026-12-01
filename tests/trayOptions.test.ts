// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cabinetsOf, deriveCabinetParts, deriveUnderSink, partBox, shopFor } from '@/design';
import { BOTTOM_SLIDE, TRAY_FRONT, TRAY_WALL } from '@/design/underSink';
import { buildJob } from '@/job/buildJob';
import { createStarterShopProfile } from '@/libraries';
import type { BoxCornerJoint, CabinetInside, CasesContext, Feature, Organizer, Part } from '@/model';
import { createBaseCabinetProject } from '@/samples/cabinet';
import { createBaseCabinetProject as drawerCabinet } from '@/samples/cabinet';
import { tabSizeOf, tabSpans } from '@/design/tabs';
import { MM_PER_INCH, len } from '@/units';

/** Roll-out trays behind doors: their front, their corners, what they run on and how far back they start. */
const profile = createStarterShopProfile();
const bottom: Organizer = { id: 'tray-bottom', kind: 'tray' };
const upper: Organizer = { id: 'tray-upper', kind: 'tray', up: len('10"') };
const cabinetWith = (inside: Partial<CabinetInside> & { organizers: Organizer[] }, joint?: BoxCornerJoint) => {
  const project = createBaseCabinetProject('frameless', 'doors');
  const stored = (project.context as CasesContext).pieces[0]!;
  stored.adjustableShelves = 0;
  stored.inside = { obstacles: [], ...inside };
  if (joint) project.context.fronts.drawers.cornerJoint = joint;
  const shop = shopFor(project, profile);
  const build = () => deriveUnderSink(cabinetsOf(project)[0]!, shop.materials, shop.hardware, project.context.fronts.drawers)!;
  return { project, shop, build, parts: () => deriveCabinetParts(project, shop).filter((p) => p.id.includes('/sink-')) };
};
const named = (parts: Part[], end: string) => parts.find((p) => p.id.endsWith(end))!;
const cut = (part: Part, id: string) => part.features.find((f) => f.id === id) as Extract<Feature, { kind: 'dado' }>;
const top = (f: { outline: { y: number }[] }) => Math.max(...f.outline.map((p) => p.y));

describe("a tray's front", () => {
  it('lower than the sides: each side is housed for it only as high as it is, and rabbeted the whole way up for the back', () => {
    const parts = cabinetWith({ organizers: [bottom] }).parts();
    for (const end of ['/tray-side-left', '/tray-side-right']) {
      const side = named(parts, end);
      expect(side.features.some((f) => f.id === 'box-rabbet-front')).toBe(false);
      expect(top(cut(side, 'box-housing-front'))).toBeCloseTo(TRAY_FRONT, 6);
      expect(top(cut(side, 'box-rabbet-back'))).toBeCloseTo(TRAY_WALL, 6);
    }
    expect(named(parts, '/tray-front').size.height).toBeCloseTo(TRAY_FRONT, 6);
  });

  it('scooped: as high as the sides, a hand-hold in its top edge down to where a low front would stop, and the rabbet full', () => {
    const parts = cabinetWith({ organizers: [bottom], trayFront: 'scoop' }).parts();
    const front = named(parts, '/tray-front');
    expect(front.size.height).toBeCloseTo(TRAY_WALL, 6);
    expect(front.shaped).toBe(true);
    const outline = (front.features[0] as Extract<Feature, { kind: 'cutout' }>).outline;
    expect(Math.min(...outline.filter((p) => p.y > 1).map((p) => p.y))).toBeCloseTo(TRAY_FRONT, 6);
    // Its top edge is whole at each end, where it meets the sides.
    expect(outline.filter((p) => p.y < TRAY_WALL - 0.01 && p.y > 0.01).every((p) => p.x > 2 * MM_PER_INCH && p.x < front.size.width - 2 * MM_PER_INCH)).toBe(true);
    const side = named(parts, '/tray-side-left');
    expect(top(cut(side, 'box-rabbet-front'))).toBeCloseTo(TRAY_WALL, 6);
    expect(side.features.some((f) => f.id === 'box-housing-front')).toBe(false);
  });

  it('how far down is one measure for both: a low front that much lower, a scoop that deep', () => {
    const front = (trayFront: 'low' | 'scoop', drop?: string) => named(cabinetWith({ organizers: [bottom], trayFront, ...(drop ? { trayFrontDrop: len(drop) } : {}) }).parts(), '/tray-front');
    expect(front('low', '2"').size.height).toBeCloseTo(TRAY_WALL - 2 * MM_PER_INCH, 6);
    const scooped = front('scoop', '2"');
    const ys = (scooped.features[0] as Extract<Feature, { kind: 'cutout' }>).outline.filter((p) => p.y > 1).map((p) => p.y);
    expect(scooped.size.height - Math.min(...ys)).toBeCloseTo(2 * MM_PER_INCH, 6);
    // Asked more than leaves 1/2" of the front over its bottom's groove, it is refused, low or scooped, with the most.
    expect(() => front('low', '6"')).toThrow(/cannot go 6" down.*The most is/);
    expect(() => front('scoop', '6"')).toThrow(/cannot go 6" down/);
  });

  it('a narrow tray has one too, down to the narrowest made, with narrower shoulders', () => {
    for (const width of ['6"', '4"']) {
      const parts = cabinetWith({ organizers: [{ id: 'narrow', kind: 'narrow', width: len(width), wall: len('8"') }], trayFront: 'scoop' }).parts();
      const [front, back] = [named(parts, '/sink-narrow/tray-front'), named(parts, '/sink-narrow/tray-back')];
      expect(front.shaped).toBe(true);
      expect(front.size.height).toBe(back.size.height);
      const outline = (front.features[0] as Extract<Feature, { kind: 'cutout' }>).outline;
      const dip = outline.filter((p) => p.y < front.size.height - 0.01 && p.y > 0.01);
      // It keeps a flat at its bottom, an inch or more, and is no deeper than that leaves room for.
      const deep = front.size.height - Math.min(...dip.map((p) => p.y));
      const flat = dip.filter((p) => Math.abs(front.size.height - p.y - deep) < 1e-6).map((p) => p.x);
      expect(Math.max(...flat) - Math.min(...flat)).toBeGreaterThanOrEqual(MM_PER_INCH - 1e-6);
      expect(deep).toBeGreaterThan(5);
      expect(deep).toBeLessThanOrEqual(TRAY_WALL - TRAY_FRONT + 1e-6);
      // At least 1/2" of its top edge is whole at each end, beyond what is in the sides' rabbets.
      expect(Math.min(...dip.map((p) => p.x))).toBeGreaterThanOrEqual(MM_PER_INCH / 2 + MM_PER_INCH / 4 - 1e-6);
      expect(Math.max(...dip.map((p) => p.x))).toBeLessThanOrEqual(front.size.width - (MM_PER_INCH / 2 + MM_PER_INCH / 4) + 1e-6);
    }
  });
});

describe("a tray's corners are the project's drawer boxes'", () => {
  it('pocket screws: butt joints, the front and the back between the sides and screwed into them', () => {
    const parts = cabinetWith({ organizers: [bottom] }, 'pocketScrews').parts();
    const [side, front, back] = [named(parts, '/tray-side-left'), named(parts, '/tray-front'), named(parts, '/tray-back')];
    expect(side.features.map((f) => f.id)).toEqual(['cutout', 'box-groove']);
    const [l, r] = [partBox(side), partBox(named(parts, '/tray-side-right'))];
    expect(front.size.width).toBeCloseTo(r.min[0]! - l.max[0]!, 6);
    const screws = (p: Part) => p.features.filter((f) => f.kind === 'pocketHole');
    // The front shows: its screws go in from inside. The back's from behind.
    expect(screws(front).length).toBeGreaterThanOrEqual(2);
    expect(screws(front).every((f) => f.face === 'A')).toBe(true);
    expect(screws(back).every((f) => f.face === 'B')).toBe(true);
  });

  it('finger joints: tabs on the ends of the front and the back, through slots in the sides, each as high as its wall', () => {
    const parts = cabinetWith({ organizers: [bottom] }, 'tabs').parts();
    const [side, front, back] = [named(parts, '/tray-side-left'), named(parts, '/tray-front'), named(parts, '/tray-back')];
    expect(front.tabbed && back.tabbed).toBe(true);
    const slots = (which: string) => side.features.filter((f) => f.id.startsWith(`tab-slot-box-${which}-`)) as Extract<Feature, { kind: 'cutout' }>[];
    expect(slots('front').length).toBeGreaterThan(0);
    expect(slots('back').length).toBeGreaterThan(0);
    expect(Math.max(...slots('front').map(top))).toBeLessThan(TRAY_FRONT);
    expect(Math.max(...slots('back').map(top))).toBeLessThan(TRAY_WALL);
    // Over its fingers the front is as wide as the tray.
    expect(front.size.width).toBeCloseTo(partBox(named(parts, '/tray-side-right')).max[0]! - partBox(side).min[0]!, 6);
  });

  it('finger joints: the groove for the bottom stops inside the ends of each side, where they show, and still takes the bottom', () => {
    const groove = (joint: BoxCornerJoint) => {
      const parts = cabinetWith({ organizers: [bottom] }, joint).parts();
      const side = named(parts, '/tray-side-left');
      const xs = cut(side, 'box-groove').outline.map((p) => p.x);
      return { from: Math.min(...xs), to: Math.max(...xs), long: side.size.width, thick: side.size.thickness, bottom: named(parts, '/tray-bottom').size.height };
    };
    const [through, stopped] = [groove('rabbet'), groove('tabs')];
    expect([through.from, through.to]).toEqual([0, through.long]);
    expect(stopped.from).toBeGreaterThanOrEqual(4);
    expect(stopped.to).toBeLessThanOrEqual(stopped.long - 4);
    // The bottom lies between the front and the back, into their grooves: the sides' grooves are longer than it is.
    expect(stopped.to - stopped.from).toBeGreaterThan(stopped.bottom + 2);
    expect(stopped.from).toBeLessThan(stopped.thick);
  });

  it('finger joints: the fingers are spread over the whole height, the lowest at the groove, which stops inside it', () => {
    const parts = cabinetWith({ organizers: [bottom], fingers: { length: len('1/2"'), between: len('1/2"') } }, 'tabs').parts();
    const [side, back] = [named(parts, '/tray-side-left'), named(parts, '/tray-back')];
    const slots = (side.features.filter((f) => f.id.startsWith('tab-slot-box-back-')) as Extract<Feature, { kind: 'cutout' }>[]).map((f) => ({ from: Math.min(...f.outline.map((p) => p.y)), to: top(f) }));
    // As far from the bottom edge as the highest is from the top one.
    expect(slots[0]!.from).toBeCloseTo(TRAY_WALL - slots.at(-1)!.to, 6);
    expect(slots[0]!.from).toBeLessThan(MM_PER_INCH / 2);
    // The back's groove ends inside its fingers: their ends are whole.
    const xs = cut(back, 'box-groove').outline.map((p) => p.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...xs)).toBeLessThanOrEqual(back.size.width - 4);
    expect(Math.min(...xs)).toBeLessThan(side.size.thickness);
  });

  it("finger joints: the fingers' size is the cabinet's own, else the project's", () => {
    const slots = (inside: Partial<CabinetInside>, fingers?: { length: ReturnType<typeof len>; between: ReturnType<typeof len> }) => {
      const made = cabinetWith({ organizers: [{ ...bottom, wall: len('8"') }], ...inside }, 'tabs');
      if (fingers) made.project.context.fronts.drawers.fingers = fingers;
      return named(made.parts(), '/tray-side-left').features.filter((f) => f.id.startsWith('tab-slot-box-back-')) as Extract<Feature, { kind: 'cutout' }>[];
    };
    const small = { length: len('1/2"'), between: len('1/2"') };
    const high = (f: { outline: { y: number }[] }) => top(f) - Math.min(...f.outline.map((p) => p.y));
    const [usual, own, projects] = [slots({}), slots({ fingers: small }), slots({}, small)];
    expect(own.length).toBeGreaterThan(usual.length);
    for (const s of own) expect(high(s)).toBeCloseTo(MM_PER_INCH / 2, 6);
    expect(projects.length).toBe(own.length);
  });

  it("or the cabinet's own, whatever the project's are", () => {
    const parts = cabinetWith({ organizers: [bottom], trayJoint: 'tabs' }, 'rabbet').parts();
    expect(named(parts, '/tray-front').tabbed).toBe(true);
    const plain = cabinetWith({ organizers: [bottom], trayJoint: 'rabbet' }, 'tabs').parts();
    expect(named(plain, '/tray-front').tabbed).toBeUndefined();
    expect(named(plain, '/tray-side-left').features.some((f) => f.id === 'box-rabbet-back')).toBe(true);
  });

  it('every joint and front gives G-code', () => {
    for (const joint of ['rabbet', 'pocketScrews', 'tabs'] as const) for (const trayFront of ['low', 'scoop'] as const) {
      const { project, shop } = cabinetWith({ organizers: [bottom, upper], trayFront }, joint);
      const job = buildJob(project, shop);
      expect(job.cabinetParts.filter((p) => p.id.includes('/sink-tray-')).length).toBeGreaterThan(9);
      expect(job.programs.length).toBeGreaterThan(0);
    }
  });
});

describe('a tray on bottom-mount slides under trays on slides at their sides', () => {
  it('is made where the upper trays hang on strips: the strips are the upper trays only', () => {
    const b = cabinetWith({ organizers: [{ ...bottom, slides: 'bottom' }, upper] }).build();
    expect(b.bottomSlides?.map((s) => s.tray)).toEqual(['cabinet-1/sink-tray-bottom']);
    expect(b.bottomSlides![0]!.name).toBe(BOTTOM_SLIDE.name);
    expect(b.slides!.lengths.reduce((n, l) => n + l.pairs, 0)).toBe(1);
    const strips = b.parts.filter((p) => p.role === 'buildOut');
    expect(strips.length).toBeGreaterThan(0);
    expect(strips.every((p) => p.id.includes('/sink-tray-upper/'))).toBe(true);
    // The strips are clear over the lower tray's walls.
    const lowTop = Math.max(...b.parts.filter((p) => p.id.includes('/sink-tray-bottom/')).map((p) => partBox(p).max[1]!));
    expect(Math.min(...strips.map((p) => partBox(p).min[1]!))).toBeGreaterThan(lowTop);
  });

  it('is as wide as the tray over it, which the open doors clear; or as wide as asked, in the middle', () => {
    const b = cabinetWith({ organizers: [{ ...bottom, slides: 'bottom' }, upper] }).build();
    expect(b.trays[0]!.width).toBeCloseTo(b.trays[1]!.width, 6);
    const x = (build: typeof b, tray: string) => {
      const boxes = build.parts.filter((p) => p.id.includes(`/sink-${tray}/tray-`)).map(partBox);
      return [Math.min(...boxes.map((k) => k.min[0]!)), Math.max(...boxes.map((k) => k.max[0]!))];
    };
    expect(x(b, 'tray-bottom')[0]).toBeCloseTo(x(b, 'tray-upper')[0]!, 6);
    const own = cabinetWith({ organizers: [{ ...bottom, slides: 'bottom', width: len('12"') }, upper] }).build();
    expect(own.trays[0]!.width).toBeCloseTo(12 * MM_PER_INCH, 6);
    const [l, r] = x(own, 'tray-bottom');
    const [ul, ur] = x(own, 'tray-upper');
    expect(l! + r!).toBeCloseTo(ul! + ur!, 6);
    expect(() => cabinetWith({ organizers: [{ ...bottom, slides: 'bottom', width: len('40"') }] }).build()).toThrow(/too wide/);
  });

  it('is refused on a frame, which would stand on its slides', () => {
    const { build } = cabinetWith({ organizers: [{ ...bottom, slides: 'bottom' }, upper], mounting: 'frame' });
    expect(() => build()).toThrow(/must be the only tray from side to side on a frame.*build-out strips/);
  });
});

describe('a tray set back', () => {
  const z = (parts: Part[], tray: string) => {
    const boxes = parts.filter((p) => p.id.includes(`/sink-${tray}/tray-`)).map(partBox);
    return { front: Math.max(...boxes.map((b) => b.max[2]!)), rear: Math.min(...boxes.map((b) => b.min[2]!)) };
  };

  it('starts that far behind the tray under it, on shorter slides, with its strips', () => {
    const [was, now] = [cabinetWith({ organizers: [bottom, upper] }).build(), cabinetWith({ organizers: [bottom, { ...upper, setBack: len('5"') }] }).build()];
    const [low, high] = [z(now.parts, 'tray-bottom'), z(now.parts, 'tray-upper')];
    expect(low.front - high.front).toBeCloseTo(5 * MM_PER_INCH, 6);
    expect(z(was.parts, 'tray-upper').front).toBeCloseTo(low.front, 6);
    // The lower tray keeps its length; the upper one is on the longest slide that still fits behind it.
    expect(now.trays[0]!.length).toBe(was.trays[0]!.length);
    expect(now.trays[1]!.length).toBeLessThan(was.trays[1]!.length);
    expect(high.front - high.rear).toBeCloseTo(now.trays[1]!.length, 6);
    for (const strip of now.parts.filter((p) => p.role === 'buildOut' && p.id.includes('/sink-tray-upper/'))) {
      expect(partBox(strip).max[2]!).toBeCloseTo(high.front, 6);
      expect(strip.size.width).toBe(now.trays[1]!.length);
    }
  });

  it('on a frame: the standards run from the front to behind it', () => {
    const b = cabinetWith({ organizers: [bottom, { ...upper, setBack: len('5"') }], mounting: 'frame' }).build();
    const standard = partBox(named(b.parts, '/sink-frame/standard-left'));
    expect(standard.max[2]!).toBeCloseTo(z(b.parts, 'tray-bottom').front, 6);
    expect(standard.min[2]!).toBeLessThanOrEqual(z(b.parts, 'tray-upper').rear + 1e-6);
  });

  it('too far for any slide says so', () => {
    expect(() => cabinetWith({ organizers: [bottom, { ...upper, setBack: len('16"') }] }).build()).toThrow(/set back too far/);
  });
});

describe('a shelf with a tray each side of the plumbing, set back', () => {
  const trap = { id: 'trap-1', kind: 'trap' as const, width: len('6"'), depth: len('10"'), clearUnder: len('12"') };
  const sides = (setBack?: string): Organizer => ({ id: 'shelf', kind: 'sideTrays', up: len('10"'), ...(setBack ? { setBack: len(setBack) } : {}) });
  const fronts = (parts: Part[]) => {
    const front = (test: (p: Part) => boolean) => Math.max(...parts.filter(test).map((p) => partBox(p).max[2]!));
    return {
      bottom: front((p) => p.id.includes('/sink-tray-bottom/tray-')),
      shelf: front((p) => p.id.endsWith('/sink-shelf')),
      cleats: front((p) => p.id.includes('/sink-shelf-cleat-')),
      left: front((p) => p.id.includes('/sink-tray-left/')),
      right: front((p) => p.id.includes('/sink-tray-right/')),
    };
  };

  it('moves the shelf, its cleats, both trays and what carries them back together, where one tray round the trap cannot go', () => {
    // One tray cut round the trap has too little left in front of its notch that far back.
    expect(() => cabinetWith({ obstacles: [trap], organizers: [bottom, { ...upper, setBack: len('10"') }] }).build()).toThrow();
    const [was, now] = [cabinetWith({ obstacles: [trap], organizers: [bottom, sides()] }).build(), cabinetWith({ obstacles: [trap], organizers: [bottom, sides('6"')] }).build()];
    const [a, b] = [fronts(was.parts), fronts(now.parts)];
    expect(b.bottom).toBeCloseTo(a.bottom, 6);
    for (const key of ['shelf', 'cleats', 'left', 'right'] as const) expect(a[key] - b[key]).toBeCloseTo(6 * MM_PER_INCH, 6);
    // The side trays are on shorter slides, and nothing of the upper level is in front of where it was set back to.
    const length = (build: typeof now, name: string) => build.trays.find((t) => t.name === name)!.length;
    expect(length(now, 'Left tray')).toBeLessThan(length(was, 'Left tray'));
    const upperParts = now.parts.filter((p) => !p.id.includes('/sink-tray-bottom/'));
    expect(Math.max(...upperParts.map((p) => partBox(p).max[2]!))).toBeCloseTo(b.shelf, 6);
  });

  it('too far back says so', () => {
    expect(() => cabinetWith({ obstacles: [trap], organizers: [bottom, sides('20"')] }).build()).toThrow(/set back too far/);
  });
});

describe('the least left at the top and the bottom of a finger joint', () => {
  const small = { length: len('1/2"'), between: len('1/2"') };
  const ends = (spans: { from: number; to: number }[], length: number) => [spans[0]!.from, length - spans.at(-1)!.to];

  it('even spacing leaves half of what is between two; a least keeps that much, with the fingers spread between', () => {
    const even = tabSpans(TRAY_WALL, tabSizeOf(small));
    expect(ends(even, TRAY_WALL)[0]).toBeLessThan(MM_PER_INCH / 4);
    const kept = tabSpans(TRAY_WALL, tabSizeOf({ ...small, end: len('1/2"') }));
    for (const end of ends(kept, TRAY_WALL)) expect(end).toBeCloseTo(MM_PER_INCH / 2, 6);
    for (const span of kept) expect(span.to - span.from).toBeCloseTo(MM_PER_INCH / 2, 6);
    for (let i = 1; i < kept.length; i++) expect(kept[i]!.from - kept[i - 1]!.to).toBeGreaterThanOrEqual(MM_PER_INCH / 2 - 1e-6);
    expect(kept.length).toBeLessThan(even.length);
    // A least that even spacing already leaves changes nothing.
    expect(tabSpans(TRAY_WALL, tabSizeOf({ ...small, end: len('1/8"') }))).toEqual(even);
  });

  it("is the trays' with the rest of the fingers' size, the cabinet's own over the project's", () => {
    const lowest = (inside: Partial<CabinetInside>, project?: { end: ReturnType<typeof len> }) => {
      const made = cabinetWith({ organizers: [bottom], ...inside }, 'tabs');
      made.project.context.fronts.drawers.fingers = { ...small, ...project };
      const slots = named(made.parts(), '/tray-side-left').features.filter((f) => f.id.startsWith('tab-slot-box-back-')) as Extract<Feature, { kind: 'cutout' }>[];
      return Math.min(...slots.flatMap((f) => f.outline.map((p) => p.y)));
    };
    expect(lowest({})).toBeLessThan(MM_PER_INCH / 4);
    expect(lowest({}, { end: len('1/2"') })).toBeCloseTo(MM_PER_INCH / 2, 6);
    expect(lowest({ fingers: { end: len('3/4"') } }, { end: len('1/2"') })).toBeCloseTo((3 * MM_PER_INCH) / 4, 6);
  });
});

describe('a drawer box with finger joints is made as a tray is', () => {
  it('its fingers over the whole height with the least kept at the ends, and the grooves stopped inside the corners', () => {
    const project = drawerCabinet('frameless', 'drawers');
    project.context.fronts.drawers.cornerJoint = 'tabs';
    project.context.fronts.drawers.fingers = { length: len('1/2"'), between: len('1/2"'), end: len('1/2"') };
    const shop = shopFor(project, profile);
    const parts = buildJob(project, shop).projectParts;
    const side = parts.find((p) => p.id.endsWith('/box-side-left'))!;
    const back = parts.find((p) => p.id.endsWith('/box-back'))!;
    const slots = (side.features.filter((f) => f.id.startsWith('tab-slot-box-back-')) as Extract<Feature, { kind: 'cutout' }>[]).map((f) => ({ from: Math.min(...f.outline.map((p) => p.y)), to: top(f) }));
    expect(slots[0]!.from).toBeCloseTo(MM_PER_INCH / 2, 6);
    expect(side.size.height - slots.at(-1)!.to).toBeCloseTo(MM_PER_INCH / 2, 6);
    for (const part of [side, back]) {
      const xs = cut(part, 'box-groove').outline.map((p) => p.x);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(4);
      expect(Math.max(...xs)).toBeLessThanOrEqual(part.size.width - 4);
    }
  });
});
