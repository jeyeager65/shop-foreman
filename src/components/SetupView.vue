<script setup lang="ts">
/**
 * A setup's layout on its blank, seen from above with the front of the machine at the bottom: the parts, what is
 * cut into them, the flip pins and the probe spot. It starts with the whole blank in view and can be zoomed (the
 * wheel, the buttons, or "Fit the parts") and dragged about; a double click shows the whole blank again.
 */
import { mdiFitToPageOutline, mdiMagnifyMinusOutline, mdiMagnifyPlusOutline, mdiSelectionSearch } from '@mdi/js';
import { partTitle } from '@/design/tags';
import { computed, ref, watch } from 'vue';
import { POCKET, arcLedge, arcSeatAt, arcShape, pocketAxis, pocketShape, slotLedge, slotShape } from '@/geometry/pocketHole';
import type { MachineProfile, Part, PlannedBlank, Setup } from '@/model';

const props = defineProps<{ setup: Setup; blank: PlannedBlank; parts: Part[]; machine: MachineProfile }>();

const W = computed(() => props.blank.size.width);
const H = computed(() => props.blank.size.height);
/** Machine Y is up; the drawing's Y is down. */
const fy = (y: number) => H.value - y;

/** Pocket holes are drawn only on a blank the CNC cuts them on. */
const cutsPockets = computed(() => props.blank.setups.some((s) => s.operationKeys.some((k) => k.endsWith(':pocketHole'))));

const placed = computed(() =>
  props.setup.placements.flatMap((p) => {
    const part = props.parts.find((x) => x.id === p.partId);
    if (!part) return [];
    // A turned part lies a quarter turn anticlockwise: its width runs along the blank's Y.
    const width = p.turned ? part.size.height : part.size.width;
    const height = p.turned ? part.size.width : part.size.height;
    const at = (q: { x: number; y: number }) =>
      p.turned
        ? { x: p.origin.x + (p.mirrored ? q.y : part.size.height - q.y), y: p.origin.y + q.x }
        : { x: p.origin.x + (p.mirrored ? part.size.width - q.x : q.x), y: p.origin.y + q.y };
    // A part may lie other face up than the rest of its blank.
    const up = p.mirrored ? 'B' : 'A';
    const cutsHere = props.setup.operationKeys.length > 0;
    const points = (outline: { x: number; y: number }[]) =>
      outline
        .map(at)
        .map((q) => `${q.x},${fy(q.y)}`)
        .join(' ');
    const outline = part.features.find((f) => f.kind === 'cutout');
    return [
      {
        id: part.id,
        name: partTitle(part),
        // The part's real outline: a case side has its toe-kick notch.
        outline: outline?.kind === 'cutout' ? points(outline.outline) : undefined,
        // Dados, rabbets and grooves show filled in the setup that has their face up.
        recesses: part.features.flatMap((f) => (f.kind === 'dado' ? [{ id: f.id, points: points(f.outline), now: f.face === up && cutsHere }] : [])),
        // The open part of each pocket hole the CNC cuts: from its seat to where it runs out at the face.
        pockets: cutsPockets.value
          ? part.features.flatMap((f) => {
              if (f.kind !== 'pocketHole') return [];
              const shape = pocketShape(part.size.thickness, POCKET.bore / 3);
              // A low-angle pocket (`pocketLook`) opens further from the edge and runs further in.
              const low = part.pocketLook?.kind === 'low' ? arcShape(part.size.thickness, POCKET.bore, part.pocketLook.angleDeg, part.pocketLook.seat) : undefined;
              const [from, to] = low ? [arcSeatAt(low, 0), low.end] : [shape.seat, shape.length];
              const { exit, inward } = pocketAxis(part.size, f.edge, f.at, f.inset);
              const corner = (u: number, v: number) => ({ x: exit.x + inward.x * u - inward.y * v, y: exit.y + inward.y * u + inward.x * v });
              const w = POCKET.bore / 2;
              const now = f.face === up && cutsHere;
              const pocket = { id: f.id, points: points([corner(from, -w), corner(to, -w), corner(to, w), corner(from, w)]), now, ledge: false };
              // With a ledge round it for a printed cover: drawn under the pocket, as far out as the CNC cuts it.
              const look = part.pocketLook;
              if (!look?.ledges?.featureIds.includes(f.id)) return [pocket];
              const open = look.kind === 'low' ? arcLedge(part.size.thickness, look.angleDeg, look.seat) : slotLedge(slotShape(part.size.thickness, 2 * look.ledges.r));
              const ledge = { id: `${f.id}/ledge`, points: points([corner(open.u0, -open.half), corner(open.u1, -open.half), corner(open.u1, open.half), corner(open.u0, open.half)]), now, ledge: true };
              return [ledge, pocket];
            })
          : [],
        x: p.origin.x,
        y: fy(p.origin.y + height),
        width,
        height,
        // A name too long for a narrow, tall part is written up it.
        tall: height > width && width < partTitle(part).length * 13,
        // Cups and holes show solid in the setup that has their face up.
        cups: part.features.flatMap((f) => {
          if (f.kind !== 'cup' && f.kind !== 'hole') return [];
          const c = at(f.center);
          return [{ id: f.id, cx: c.x, cy: fy(c.y), r: f.diameter / 2, now: f.face === up && cutsHere }];
        }),
      },
    ];
  }),
);
const probe = computed(() => {
  const s = props.machine.probe.clearSquare;
  const { at } = props.setup.probeSpot;
  // On a tiled blank that has been slid, the spot is where the machine finds it: further up the sheet.
  const y = at.y + (props.setup.tile?.shift ?? 0);
  return { x: at.x - s / 2, y: fy(y + s / 2), width: s, height: s };
});
/**
 * A tiled blank: the part of it this setup does not cut (the other setup's band), the
 * join between the two, and the pins of the first setup, which the second sits on.
 */
const tile = computed(() => {
  const t = props.setup.tile;
  if (!t) return undefined;
  const join = t.from > 0 ? t.from : t.to;
  const other = t.from > 0 ? { y: fy(join), height: join } : { y: 0, height: H.value - join };
  return { join: fy(join), other, pins: props.blank.setups[0]?.pinHoles ?? [] };
});
const cutsOutline = computed(() => props.setup.operationKeys.some((k) => k.endsWith(':cutout')));

/** The whole picture: the blank and a little round it. */
const PAD = 20;
const full = computed(() => ({ x: -PAD, y: -PAD, width: W.value + 2 * PAD, height: H.value + 2 * PAD }));
/** What is in view: how many times the whole picture is magnified, and the point of it at the middle. */
const zoom = ref(1);
const centre = ref({ x: 0, y: 0 });
const MAX_ZOOM = 40;
const svg = ref<SVGSVGElement | null>(null);
const viewBox = computed(() => {
  const w = full.value.width / zoom.value;
  const h = full.value.height / zoom.value;
  return `${centre.value.x - w / 2} ${centre.value.y - h / 2} ${w} ${h}`;
});
function showAll() {
  zoom.value = 1;
  centre.value = { x: full.value.x + full.value.width / 2, y: full.value.y + full.value.height / 2 };
}
// Another blank or setup starts with all of it in view.
watch(() => [props.blank.id, props.setup.index, W.value, H.value], showAll, { immediate: true });

/** As close as shows every part: on a big piece the parts are a small part of the picture. */
function fitParts() {
  const boxes = placed.value;
  if (!boxes.length) return showAll();
  const x0 = Math.min(...boxes.map((b) => b.x)) - PAD;
  const y0 = Math.min(...boxes.map((b) => b.y)) - PAD;
  const x1 = Math.max(...boxes.map((b) => b.x + b.width)) + PAD;
  const y1 = Math.max(...boxes.map((b) => b.y + b.height)) + PAD;
  const fit = Math.min(full.value.width / (x1 - x0), full.value.height / (y1 - y0));
  if (fit <= 1.02) return showAll();
  zoom.value = Math.min(MAX_ZOOM, fit);
  centre.value = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/** A pointer's place in the picture's own coordinates. */
function inPicture(e: MouseEvent): { x: number; y: number } | undefined {
  const el = svg.value;
  const matrix = el?.getScreenCTM();
  if (!el || !matrix) return undefined;
  const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  return { x: point.x, y: point.y };
}
/** Zooms by a factor, keeping the point `at` (left out, the middle) where it is on the screen. */
function zoomBy(factor: number, at?: { x: number; y: number }) {
  const next = Math.min(MAX_ZOOM, Math.max(1, zoom.value * factor));
  if (next === zoom.value) return;
  if (next === 1) return showAll();
  const about = at ?? centre.value;
  const k = zoom.value / next;
  centre.value = { x: about.x + (centre.value.x - about.x) * k, y: about.y + (centre.value.y - about.y) * k };
  zoom.value = next;
}
function onWheel(e: WheelEvent) {
  e.preventDefault();
  zoomBy(e.deltaY < 0 ? 1.25 : 0.8, inPicture(e));
}
/** A drag: where it started in the picture, and where the middle was then. */
let drag: { from: { x: number; y: number }; centre: { x: number; y: number }; matrix: DOMMatrix } | null = null;
function onDown(e: PointerEvent) {
  const matrix = svg.value?.getScreenCTM()?.inverse();
  if (zoom.value === 1 || !matrix) return;
  drag = { from: new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix), centre: { ...centre.value }, matrix };
  (e.currentTarget as Element).setPointerCapture(e.pointerId);
}
function onMove(e: PointerEvent) {
  if (!drag) return;
  // Measured with the view as it was when the drag began, so the picture follows the pointer.
  const now = new DOMPoint(e.clientX, e.clientY).matrixTransform(drag.matrix);
  centre.value = { x: drag.centre.x - (now.x - drag.from.x), y: drag.centre.y - (now.y - drag.from.y) };
}
const onUp = () => (drag = null);
</script>

<template>
  <div class="tools">
    <v-btn :icon="mdiMagnifyPlusOutline" size="small" variant="text" aria-label="Zoom in" title="Zoom in" data-test="setup-zoom-in" @click="zoomBy(1.5)" />
    <v-btn :icon="mdiMagnifyMinusOutline" size="small" variant="text" aria-label="Zoom out" title="Zoom out" :disabled="zoom === 1" data-test="setup-zoom-out" @click="zoomBy(1 / 1.5)" />
    <v-btn :icon="mdiSelectionSearch" size="small" variant="text" aria-label="Fit the parts" title="Fit the parts" data-test="setup-fit-parts" @click="fitParts" />
    <v-btn :icon="mdiFitToPageOutline" size="small" variant="text" aria-label="Show the whole blank" title="Show the whole blank" :disabled="zoom === 1" data-test="setup-show-all" @click="showAll" />
    <span class="text-caption text-medium-emphasis ml-2" data-test="setup-zoom">{{ zoom === 1 ? 'Scroll to zoom' : `${zoom.toFixed(1)}× · drag to move, double click for the whole blank` }}</span>
  </div>
  <svg
    ref="svg"
    :viewBox="viewBox"
    class="setup-view"
    :class="{ zoomed: zoom > 1 }"
    role="img"
    :aria-label="`Setup ${setup.index} layout`"
    @wheel="onWheel"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @dblclick="showAll"
  >
    <rect x="0" y="0" :width="W" :height="H" class="blank" />
    <line v-if="setup.pinHoles.length && !tile" :x1="W / 2" y1="-12" :x2="W / 2" :y2="H + 12" class="axis" />
    <g v-for="p in placed" :key="p.id">
      <polygon v-if="p.outline" :points="p.outline" :class="cutsOutline ? 'part now' : 'part'" />
      <rect v-else :x="p.x" :y="p.y" :width="p.width" :height="p.height" :class="cutsOutline ? 'part now' : 'part'" />
      <polygon v-for="r in p.recesses" :key="r.id" :points="r.points" :class="r.now ? 'recess now' : 'recess'" />
      <polygon v-for="r in p.pockets" :key="r.id" :points="r.points" :class="['recess', { now: r.now, ledge: r.ledge }]" />
      <circle v-for="c in p.cups" :key="c.id" :cx="c.cx" :cy="c.cy" :r="c.r" :class="c.now ? 'cup now' : 'cup'" />
      <text
        :x="p.x + p.width / 2"
        :y="p.y + p.height / 2"
        class="name"
        :transform="p.tall ? `rotate(-90 ${p.x + p.width / 2} ${p.y + p.height / 2})` : undefined"
      >{{ p.name }}</text>
    </g>
    <template v-if="tile">
      <rect x="0" :y="tile.other.y" :width="W" :height="tile.other.height" class="other-band" />
      <line x1="-12" :y1="tile.join" :x2="W + 12" :y2="tile.join" class="axis" />
      <circle v-for="(pin, i) in tile.pins" :key="`t${i}`" :cx="pin.x" :cy="fy(pin.y)" r="9" class="pin" />
    </template>
    <circle v-for="(pin, i) in tile ? [] : setup.pinHoles" :key="i" :cx="pin.x" :cy="fy(pin.y)" r="9" class="pin" />
    <rect v-bind="probe" class="probe" />
  </svg>
</template>

<style scoped>
.tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}
.setup-view {
  width: 100%;
  max-height: 640px;
  touch-action: none;
}
.setup-view.zoomed {
  cursor: grab;
}
/* Lines keep their weight on the screen however far in the picture is zoomed. */
.setup-view :is(rect, polygon, circle, line) {
  vector-effect: non-scaling-stroke;
}
.blank {
  fill: #2e323b;
}
.part {
  fill: none;
  stroke: #8b93a1;
  stroke-width: 1.5;
  stroke-dasharray: 6 5;
}
.part.now {
  stroke: #7fb0ff;
  stroke-dasharray: none;
}
.cup {
  fill: none;
  stroke: #8b93a1;
  stroke-dasharray: 4 4;
  stroke-width: 1.5;
}
.cup.now {
  fill: #7fb0ff;
  stroke: #7fb0ff;
  stroke-dasharray: none;
}
.recess {
  fill: none;
  stroke: #8b93a1;
  stroke-dasharray: 4 4;
  stroke-width: 1;
}
.recess.now {
  fill: rgba(127, 176, 255, 0.35);
  stroke: #7fb0ff;
  stroke-dasharray: none;
}
/* A ledge round a pocket for a printed cover: shallow, so a fainter fill under the pocket's. */
.recess.ledge.now {
  fill: rgba(127, 176, 255, 0.15);
}
.pin {
  fill: #f0a45d;
}
/* The band of a tiled blank that the other setup cuts. */
.other-band {
  fill: rgba(10, 12, 16, 0.55);
}
.axis {
  stroke: #f0a45d;
  stroke-width: 1.5;
  stroke-dasharray: 8 6;
}
.probe {
  fill: none;
  stroke: #7ddc9a;
  stroke-width: 2;
}
.name {
  fill: #9aa3b2;
  font-size: 22px;
  text-anchor: middle;
}
</style>
