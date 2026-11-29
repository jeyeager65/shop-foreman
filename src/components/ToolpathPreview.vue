<script setup lang="ts">
/**
 * Top view of a G-code file's moves as cnc-gcode-tools parsed them, coloured by bit. It starts with the whole
 * stock in view and can be zoomed (the wheel, the buttons, or "Fit the cuts") and dragged about; a double click
 * shows the whole stock again. The moves are drawn again at each zoom, so the lines stay thin. The picture takes
 * the stock's own proportions.
 */
import { mdiFitToPageOutline, mdiMagnifyMinusOutline, mdiMagnifyPlusOutline, mdiSelectionSearch } from '@mdi/js';
import { onMounted, ref, shallowRef, watch } from 'vue';
import { type GCodeParserInstance, loadGCodeTools } from '@/gcode/gcodeTools';

const props = defineProps<{ gcode: string }>();
const emit = defineEmits<{ parsed: [parser: GCodeParserInstance] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const problem = ref('');
const toolNumbers = ref<number[]>([]);
const names = ref<Record<number, string>>({});
const COLORS = ['#7fb0ff', '#f0a45d', '#7ddc9a', '#d59cff', '#ffd866'];
const colorOf = (n: number) => COLORS[(n - 1 + COLORS.length) % COLORS.length]!;

type Segments = Awaited<ReturnType<GCodeParserInstance['parseString']>>;
type Box = { xmin: number; xmax: number; ymin: number; ymax: number };
const segments = shallowRef<Segments>([]);
const stock = shallowRef<Box | null>(null);
/** What is in view: how many times the whole-stock view is magnified, and the point of the stock (mm) at the middle. */
const zoom = ref(1);
const centre = ref({ x: 0, y: 0 });
const MAX_ZOOM = 40;

/** Canvas pixels a millimetre with the whole stock in view. */
function baseScale(el: HTMLCanvasElement, s: Box): number {
  return Math.min(el.width / (s.xmax - s.xmin), el.height / (s.ymax - s.ymin)) * 0.94;
}

function render() {
  const el = canvas.value;
  const ctx = el?.getContext('2d');
  const s = stock.value;
  if (!el || !ctx || !s) return;
  const scale = baseScale(el, s) * zoom.value;
  const X = (x: number) => el.width / 2 + (x - centre.value.x) * scale;
  const Y = (y: number) => el.height / 2 - (y - centre.value.y) * scale;

  ctx.clearRect(0, 0, el.width, el.height);
  ctx.fillStyle = '#2e323b';
  ctx.fillRect(X(s.xmin), Y(s.ymax), (s.xmax - s.xmin) * scale, (s.ymax - s.ymin) * scale);
  for (const pass of ['rapid', 'cut'] as const) {
    for (const seg of segments.value) {
      if (seg.type !== pass) continue;
      ctx.beginPath();
      ctx.setLineDash(pass === 'rapid' ? [4, 4] : []);
      ctx.strokeStyle = pass === 'rapid' ? '#5d6573' : colorOf(seg.toolNumber);
      ctx.lineWidth = 1;
      ctx.moveTo(X(seg.start.x), Y(seg.start.y));
      ctx.lineTo(X(seg.end.x), Y(seg.end.y));
      ctx.stroke();
    }
  }
}

/** The whole stock in view. */
function showAll() {
  const s = stock.value;
  if (!s) return;
  zoom.value = 1;
  centre.value = { x: (s.xmin + s.xmax) / 2, y: (s.ymin + s.ymax) / 2 };
  render();
}

/** As close as shows every cut: on a big piece the parts are a small part of the picture. */
function fitCuts() {
  const el = canvas.value;
  const s = stock.value;
  const cuts = segments.value.filter((seg) => seg.type === 'cut');
  if (!el || !s || !cuts.length) return showAll();
  const xs = cuts.flatMap((seg) => [seg.start.x, seg.end.x]);
  const ys = cuts.flatMap((seg) => [seg.start.y, seg.end.y]);
  const box = { xmin: Math.min(...xs), xmax: Math.max(...xs), ymin: Math.min(...ys), ymax: Math.max(...ys) };
  const fit = Math.min(el.width / Math.max(1, box.xmax - box.xmin), el.height / Math.max(1, box.ymax - box.ymin)) * 0.92;
  zoom.value = Math.min(MAX_ZOOM, Math.max(1, fit / baseScale(el, s)));
  centre.value = { x: (box.xmin + box.xmax) / 2, y: (box.ymin + box.ymax) / 2 };
  render();
}

/** Zooms by a factor, keeping the point under `at` (canvas pixels; left out, the middle) where it is. */
function zoomBy(factor: number, at?: { x: number; y: number }) {
  const el = canvas.value;
  const s = stock.value;
  if (!el || !s) return;
  const next = Math.min(MAX_ZOOM, Math.max(1, zoom.value * factor));
  if (next === zoom.value) return;
  const before = baseScale(el, s) * zoom.value;
  const after = baseScale(el, s) * next;
  const px = (at?.x ?? el.width / 2) - el.width / 2;
  const py = (at?.y ?? el.height / 2) - el.height / 2;
  centre.value = { x: centre.value.x + px / before - px / after, y: centre.value.y - py / before + py / after };
  zoom.value = next;
  if (next === 1) return showAll();
  render();
}

/** A pointer's place on the canvas, in the canvas's own pixels. */
function onCanvas(e: MouseEvent) {
  const el = canvas.value!;
  const box = el.getBoundingClientRect();
  return { x: ((e.clientX - box.left) * el.width) / box.width, y: ((e.clientY - box.top) * el.height) / box.height };
}
function onWheel(e: WheelEvent) {
  e.preventDefault();
  zoomBy(e.deltaY < 0 ? 1.25 : 0.8, onCanvas(e));
}
let drag: { x: number; y: number } | null = null;
function onDown(e: PointerEvent) {
  if (zoom.value === 1) return;
  drag = onCanvas(e);
  (e.target as HTMLElement).setPointerCapture(e.pointerId);
}
function onMove(e: PointerEvent) {
  const el = canvas.value;
  const s = stock.value;
  if (!drag || !el || !s) return;
  const now = onCanvas(e);
  const scale = baseScale(el, s) * zoom.value;
  centre.value = { x: centre.value.x - (now.x - drag.x) / scale, y: centre.value.y + (now.y - drag.y) / scale };
  drag = now;
  render();
}
const onUp = () => (drag = null);

async function draw() {
  problem.value = '';
  try {
    const parser = new (loadGCodeTools().GCodeParser)();
    segments.value = await parser.parseString(props.gcode);
    emit('parsed', parser);
    stock.value = parser.simMeta.stock ?? null;
    // The picture is as tall for its width as the stock, within reason: a long sheet is not a sliver in a square.
    const s = stock.value;
    if (canvas.value && s) canvas.value.height = Math.round(canvas.value.width * Math.min(1.6, Math.max(0.6, (s.ymax - s.ymin) / (s.xmax - s.xmin))));
    toolNumbers.value = [...new Set(segments.value.filter((s) => s.type === 'cut').map((s) => s.toolNumber))].sort();
    names.value = Object.fromEntries([...parser.simMeta.tools].map(([n, t]) => [n, t.name ?? `Bit ${n}`]));
    showAll();
  } catch (e) {
    problem.value = `cnc-gcode-tools could not read this file: ${e instanceof Error ? e.message : String(e)}`;
  }
}

onMounted(draw);
watch(() => props.gcode, draw);
</script>

<template>
  <div>
    <v-alert v-if="problem" type="error" variant="tonal" density="compact">{{ problem }}</v-alert>
    <div class="tools">
      <v-btn :icon="mdiMagnifyPlusOutline" size="small" variant="text" aria-label="Zoom in" title="Zoom in" data-test="preview-zoom-in" @click="zoomBy(1.5)" />
      <v-btn :icon="mdiMagnifyMinusOutline" size="small" variant="text" aria-label="Zoom out" title="Zoom out" :disabled="zoom === 1" data-test="preview-zoom-out" @click="zoomBy(1 / 1.5)" />
      <v-btn :icon="mdiSelectionSearch" size="small" variant="text" aria-label="Fit the cuts" title="Fit the cuts" data-test="preview-fit-cuts" @click="fitCuts" />
      <v-btn :icon="mdiFitToPageOutline" size="small" variant="text" aria-label="Show the whole stock" title="Show the whole stock" :disabled="zoom === 1" data-test="preview-show-all" @click="showAll" />
      <span class="text-caption text-medium-emphasis ml-2" data-test="preview-zoom">{{ zoom === 1 ? 'Scroll to zoom' : `${zoom.toFixed(1)}× · drag to move, double click for the whole stock` }}</span>
    </div>
    <canvas
      ref="canvas"
      width="1400"
      height="1400"
      class="preview"
      :class="{ zoomed: zoom > 1 }"
      @wheel="onWheel"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @dblclick="showAll"
    />
    <div class="legend text-caption text-medium-emphasis">
      <span v-for="n in toolNumbers" :key="n"><i :style="{ background: colorOf(n) }" />{{ names[n] ?? `Bit ${n}` }}</span>
      <span><i class="rapid" />Rapid</span>
    </div>
  </div>
</template>

<style scoped>
.tools {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
}
.preview {
  width: 100%;
  max-width: 760px;
  display: block;
  margin: 0 auto;
  touch-action: none;
}
.preview.zoomed {
  cursor: grab;
}
.legend {
  display: flex;
  gap: 16px;
  justify-content: center;
  flex-wrap: wrap;
}
.legend i {
  display: inline-block;
  width: 18px;
  height: 2px;
  margin-right: 6px;
  vertical-align: middle;
}
.legend i.rapid {
  background: repeating-linear-gradient(90deg, #5d6573 0 4px, transparent 4px 8px);
}
</style>
