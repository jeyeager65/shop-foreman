/**
 * A drawing of what one setup cuts on its blank, for someone who makes the toolpaths in a CAM program of their
 * own: the shapes as designed (not toolpaths), in the blank's coordinates with its front-left corner at 0,0, in
 * mm, one layer for each kind of cut at each depth. Written as SVG and as DXF; the DXF's layers may be named
 * the way Estlcam reads to make its toolpaths by itself (`Part;;19.5`).
 *
 * What a CAM program adds for itself is left out: tabs, the order of cuts, the bits. So is what a flat drawing
 * cannot say: a pocket hole's ramp.
 */
import { partTitle } from '@/design/tags';
import type { Feature, MachineProfile, Mm, Part, PlannedBlank, Point, ResolvedPlan, Setup } from '@/model';
import { pinHoleDiameter, workFace } from '@/plan';
import type { Job } from './buildJob';

/** A kind of cut, as a CAM program takes it. */
export type DrawingKind = 'drill' | 'pocket' | 'engrave' | 'inside' | 'outside';

export type DrawingShape =
  /** A closed outline. */
  | { polygon: Point[] }
  | { circle: Point; diameter: Mm }
  /** A line the bit runs on: closed back to its start, or open. */
  | { line: Point[]; closed: boolean };

export interface DrawingLayer {
  kind: DrawingKind;
  /** How deep, from the face that is up. A cut through the stock is its thickness; the flip pins' holes go on into the spoilboard. */
  depth: Mm;
  through: boolean;
  /** What it is, from the plan's rows: "Hinge cups", "Panel pocket". */
  what: string[];
  shapes: DrawingShape[];
}

export interface BlankDrawing {
  /** The setup's file name with no extension: its G-code file's. */
  name: string;
  title: string;
  size: { width: Mm; height: Mm; thickness: Mm };
  layers: DrawingLayer[];
  /** Each part's name, at its middle. */
  labels: { text: string; at: Point }[];
  /** Work of this setup the drawing does not show, in words. */
  leftOut: string[];
}

const ORDER: DrawingKind[] = ['drill', 'pocket', 'engrave', 'inside', 'outside'];
const round = (v: number, places = 3) => Number(v.toFixed(places));

/** What one setup cuts, as shapes on its blank. `parts` are the job's, as designed. */
export function setupDrawing(plan: Pick<ResolvedPlan, 'operations'>, blank: PlannedBlank, setup: Setup, parts: Part[], machine: MachineProfile, name: string, title: string): BlankDrawing {
  const thickness = blank.size.thickness;
  const layers: DrawingLayer[] = [];
  /** `past`: a cut that goes on below the stock keeps its depth (the flip pins' holes, into the spoilboard). */
  const add = (kind: DrawingKind, depth: Mm, what: string, shape: DrawingShape, past = false) => {
    const through = depth >= thickness - 1e-6;
    const d = round(through && !past ? thickness : depth, 2);
    let layer = layers.find((l) => l.kind === kind && l.depth === d);
    if (!layer) layers.push((layer = { kind, depth: d, through, what: [], shapes: [] }));
    if (!layer.what.includes(what)) layer.what.push(what);
    layer.shapes.push(shape);
  };
  const leftOut: string[] = [];
  const labels: BlankDrawing['labels'] = [];
  const byId = new Map(parts.map((p) => [p.id, p]));

  for (const placement of setup.placements) {
    const part = byId.get(placement.partId);
    if (!part) continue;
    // As the setup's picture places it: a turned part lies a quarter turn anticlockwise, a mirrored one face B up.
    const at = (q: Point): Point =>
      placement.turned
        ? { x: placement.origin.x + (placement.mirrored ? q.y : part.size.height - q.y), y: placement.origin.y + q.x }
        : { x: placement.origin.x + (placement.mirrored ? part.size.width - q.x : q.x), y: placement.origin.y + q.y };
    const up = placement.mirrored ? 'B' : 'A';
    labels.push({ text: partTitle(part), at: at({ x: part.size.width / 2, y: part.size.height / 2 }) });
    for (const key of setup.operationKeys) {
      const op = plan.operations.find((o) => o.key === key);
      if (!op || op.method !== 'cnc' || op.source.kind !== 'features') continue;
      for (const ref of op.source.refs) {
        if (ref.partId !== part.id) continue;
        const feature = part.features.find((f) => f.id === ref.featureId);
        if (!feature) continue;
        const face = workFace(op, feature);
        if (face && face !== up) continue;
        const drawn = shapeOf(feature, at, thickness, op.depth);
        if (drawn) add(drawn.kind, drawn.depth, op.label, drawn.shape);
        else if (!leftOut.includes(op.label)) leftOut.push(op.label);
      }
    }
  }
  // The flip pins' holes are the blank's, not a part's.
  const pins = plan.operations.find((o) => o.kind === 'pinHole' && setup.operationKeys.includes(o.key));
  if (pins) for (const pin of setup.pinHoles) add('drill', pins.depth, pins.label, { circle: pin, diameter: round(pinHoleDiameter(machine)) }, true);

  layers.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.depth - b.depth);
  return { name, title, size: { width: blank.size.width, height: blank.size.height, thickness }, layers, labels, leftOut };
}

/** A feature as a flat shape, or nothing when a flat drawing cannot say it. `fallback` is its row's depth, for a cut with none of its own. */
function shapeOf(feature: Feature, at: (q: Point) => Point, thickness: Mm, fallback: Mm): { kind: DrawingKind; depth: Mm; shape: DrawingShape } | undefined {
  switch (feature.kind) {
    case 'cutout':
      return { kind: feature.inside ? 'inside' : 'outside', depth: thickness, shape: { polygon: feature.outline.map(at) } };
    case 'pocket':
    case 'dado':
      return { kind: 'pocket', depth: feature.depth, shape: { polygon: feature.outline.map(at) } };
    case 'cup':
    case 'hole':
      return { kind: 'drill', depth: feature.depth, shape: { circle: at(feature.center), diameter: round(feature.diameter) } };
    case 'bevel':
      return { kind: 'engrave', depth: feature.depth, shape: { line: feature.path.map(at), closed: true } };
    case 'edgeProfile':
      return { kind: 'engrave', depth: fallback, shape: { line: feature.path.map(at), closed: true } };
    case 'slot': {
      const [a, b] = feature.path;
      // A straight, square-bottomed groove is the rectangle it clears; a curved or shaped one is the line its bit runs on.
      if (!feature.profile && feature.path.length === 2 && a && b) {
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const n = { x: (-(b.y - a.y) / length) * (feature.width / 2), y: ((b.x - a.x) / length) * (feature.width / 2) };
        return { kind: 'pocket', depth: feature.depth, shape: { polygon: [{ x: a.x + n.x, y: a.y + n.y }, { x: b.x + n.x, y: b.y + n.y }, { x: b.x - n.x, y: b.y - n.y }, { x: a.x - n.x, y: a.y - n.y }].map(at) } };
      }
      return { kind: 'engrave', depth: feature.depth, shape: { line: feature.path.map(at), closed: false } };
    }
    default:
      return undefined;
  }
}

/** A depth as it is written: no more decimals than it has. */
const depthText = (mm: Mm) => String(round(mm, 2));

const WORDS: Record<DrawingKind, string> = { drill: 'Drill', pocket: 'Pocket', engrave: 'On the line', inside: 'Inside cut', outside: 'Outside cut' };
/** Estlcam's words for each kind of cut, as it reads them at the start of a layer's name. */
const ESTLCAM: Record<DrawingKind, string> = { drill: 'Drill', pocket: 'Pocket', engrave: 'Engraving', inside: 'Hole', outside: 'Part' };

/**
 * A layer's name. Plain: what it is and how deep, in words (`Outside cut 19mm through`). For Estlcam: its kind
 * of toolpath, no tool (the tool list is the user's own) and the depth, which for a cut through the stock is the
 * thickness and `throughExtra` more: `Part;;19.5`.
 */
export function layerName(layer: DrawingLayer, style: 'plain' | 'estlcam', throughExtra: Mm, thickness: Mm = layer.depth): string {
  const past = layer.depth > thickness + 1e-6;
  if (style === 'estlcam') return `${ESTLCAM[layer.kind]};;${depthText(layer.through && !past ? layer.depth + throughExtra : layer.depth)}`;
  return `${WORDS[layer.kind]} ${depthText(layer.depth)}mm${past ? ' into the spoilboard' : layer.through ? ' through' : ''}`;
}

/** A colour a layer, so that a program that goes by colour can tell them apart: an outside cut is always black. */
const COLOURS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#9a6324', '#800000', '#808000', '#000075'];
const colourOf = (layer: DrawingLayer, index: number) => (layer.kind === 'outside' ? '#000000' : COLOURS[index % COLOURS.length]!);

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The drawing as SVG, in mm, the blank's front at the bottom: a group a layer, named and coloured, no fills. */
export function drawingSvg(drawing: BlankDrawing): string {
  const { width, height } = drawing.size;
  // The machine's Y runs up the page.
  const y = (v: number) => round(height - v);
  const pts = (points: Point[]) => points.map((p) => `${round(p.x)},${y(p.y)}`).join(' ');
  const groups = drawing.layers.map((layer, i) => {
    const name = layerName(layer, 'plain', 0, drawing.size.thickness);
    const stroke = colourOf(layer, i);
    const shapes = layer.shapes.map((s) =>
      'circle' in s
        ? `    <circle cx="${round(s.circle.x)}" cy="${y(s.circle.y)}" r="${round(s.diameter / 2)}"/>`
        : 'polygon' in s
          ? `    <polygon points="${pts(s.polygon)}"/>`
          : s.closed
            ? `    <polygon points="${pts(s.line)}"/>`
            : `    <polyline points="${pts(s.line)}"/>`,
    );
    return [`  <g id="${xml(name.replace(/\s+/g, '-'))}" inkscape:groupmode="layer" inkscape:label="${xml(name)}" data-kind="${layer.kind}" data-depth-mm="${depthText(layer.depth)}" fill="none" stroke="${stroke}" stroke-width="0.25">`, `    <desc>${xml(layer.what.join(', '))}</desc>`, ...shapes, '  </g>'].join('\n');
  });
  const labels = drawing.labels.map((l) => `    <text x="${round(l.at.x)}" y="${y(l.at.y)}" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#888888">${xml(l.text)}</text>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${round(width)}mm" height="${round(height)}mm" viewBox="0 0 ${round(width)} ${round(height)}">`,
    `  <title>${xml(drawing.title)}</title>`,
    `  <desc>${xml(`Stock ${round(width)} x ${round(height)} x ${round(drawing.size.thickness)} mm, its front-left corner at the bottom left. One group a kind of cut and depth; shapes are as designed, not toolpaths.${drawing.leftOut.length ? ` Not drawn: ${drawing.leftOut.join(', ')}.` : ''}`)}</desc>`,
    `  <g id="Stock" inkscape:groupmode="layer" inkscape:label="Stock" fill="none" stroke="#bbbbbb" stroke-width="0.25" stroke-dasharray="2 2">`,
    `    <rect x="0" y="0" width="${round(width)}" height="${round(height)}"/>`,
    '  </g>',
    ...groups,
    `  <g id="Labels" inkscape:groupmode="layer" inkscape:label="Labels">`,
    ...labels,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

/**
 * The drawing as an ASCII DXF (R12, which every CAM program reads): closed polylines, circles and the parts'
 * names as text, in mm, a layer a kind of cut and depth. `Stock` and `Labels` are layers no toolpath is made from.
 */
export function drawingDxf(drawing: BlankDrawing, style: 'plain' | 'estlcam', throughExtra: Mm = 0): string {
  const out: (string | number)[] = [];
  const put = (...pairs: (string | number)[]) => out.push(...pairs);
  const named = drawing.layers.map((layer, i) => ({ layer, name: layerName(layer, style, throughExtra, drawing.size.thickness), colour: (i % 6) + 1 }));
  const tables = [{ name: 'Stock', colour: 8 }, ...named.map((n) => ({ name: n.name, colour: n.layer.kind === 'outside' ? 7 : n.colour })), { name: 'Labels', colour: 9 }];

  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, tables.length);
  for (const t of tables) put(0, 'LAYER', 2, t.name, 70, 0, 62, t.colour, 6, 'CONTINUOUS');
  put(0, 'ENDTAB', 0, 'ENDSEC');

  put(0, 'SECTION', 2, 'ENTITIES');
  const polyline = (layer: string, points: Point[], closed: boolean) => {
    put(0, 'POLYLINE', 8, layer, 66, 1, 70, closed ? 1 : 0);
    for (const p of points) put(0, 'VERTEX', 8, layer, 10, round(p.x), 20, round(p.y));
    put(0, 'SEQEND', 8, layer);
  };
  const { width, height } = drawing.size;
  polyline('Stock', [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }], true);
  for (const { layer, name } of named) {
    for (const s of layer.shapes) {
      if ('circle' in s) put(0, 'CIRCLE', 8, name, 10, round(s.circle.x), 20, round(s.circle.y), 40, round(s.diameter / 2));
      else if ('polygon' in s) polyline(name, s.polygon, true);
      else polyline(name, s.line, s.closed);
    }
  }
  for (const l of drawing.labels) put(0, 'TEXT', 8, 'Labels', 10, round(l.at.x), 20, round(l.at.y), 40, 8, 1, l.text.replace(/[^\x20-\x7e]/g, '?'));
  put(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}

/** The drawings of a job: one for each setup that has something to cut, named as its G-code file. */
export function jobDrawings(job: Job, machine: MachineProfile): BlankDrawing[] {
  const parts = [...job.parts, ...job.cabinetParts];
  return job.programs.flatMap((program) => {
    const blank = job.plan.blanks.find((b) => b.id === program.blank.id);
    if (!blank) return [];
    const name = program.fileName.replace(/\.gcode$/, '');
    return [setupDrawing(job.plan, blank, program.setup, parts, machine, name, `${program.blank.label}: setup ${program.setup.index}, ${program.faces.summary}`)];
  });
}

export type DrawingFormat = 'svg' | 'dxf' | 'estlcam';
/** A drawing's file, in one of the three forms it is offered in. */
export function drawingFile(drawing: BlankDrawing, format: DrawingFormat, machine: MachineProfile): { name: string; text: string; type: string } {
  if (format === 'svg') return { name: `${drawing.name}.svg`, text: drawingSvg(drawing), type: 'image/svg+xml' };
  if (format === 'dxf') return { name: `${drawing.name}.dxf`, text: drawingDxf(drawing, 'plain'), type: 'application/dxf' };
  return { name: `${drawing.name}-estlcam.dxf`, text: drawingDxf(drawing, 'estlcam', machine.throughExtra ?? 0), type: 'application/dxf' };
}
