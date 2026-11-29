<script setup lang="ts">
/**
 * The stock the job needs, on Plan. A one-blank job shows it large; a job with several
 * blanks lists them, a row per blank: its size, what is cut from it and which face is up.
 * Opening a row shows its setups and what each cuts. A blank is the smallest that works,
 * cut from the usual piece, unless the user gives it a piece or a border of its own
 * (`editable`, `PieceFields`). Where a smaller border would save a piece, it is offered.
 * Warnings about the stock are in the screen's checks strip.
 */
import { mdiChevronDown } from '@mdi/js';
import { computed, ref } from 'vue';
import BlankCutMark from '@/components/BlankCutMark.vue';
import LengthField from '@/components/LengthField.vue';
import PanelTitle from '@/components/PanelTitle.vue';
import PieceFields from '@/components/PieceFields.vue';
import SheetDiagrams from '@/components/SheetDiagrams.vue';
import { jobBorderOffers, jobGroupingCost, jobLeftoverOffers, repackJob } from '@/job/buildJob';
import type { Length, PlannedBlank, Setup } from '@/model';
import { partTitle } from '@/design/tags';
import { type BorderOffer, type LeftoverOffer, removePiece, setupFaces, takeBorderOffer, takeLeftoverOffer } from '@/plan';
import { useAppStore } from '@/stores/app';

const props = defineProps<{ editable?: boolean }>();

const store = useAppStore();
const choice = computed(() => store.project?.plan.blank);
const plan = computed(() => store.job.job?.plan);
const blanks = computed(() => plan.value?.blanks ?? []);
/** The one blank of a one-blank job: the large figure, and the piece the user may enter. */
const blank = computed(() => (blanks.value.length === 1 ? blanks.value[0] : undefined));
const materialOf = (id: string) => store.materials.find((m) => m.id === id);
const material = computed(() => materialOf(blanks.value[0]?.materialId ?? ''));
const unmeasured = computed(() => material.value?.tuneMe.includes('measuredThickness') ?? false);
const allParts = computed(() => {
  const job = store.job.job;
  return job ? [...job.parts, ...job.cabinetParts] : [];
});
const partNames = (ids: string[]) => ids.map((id) => { const part = allParts.value.find((p) => p.id === id); return part ? partTitle(part) : id; }).join(', ');
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** Which face of each part is up, in the parts' own words ("Inside face up"). */
const facesOf = (setup: Setup) => {
  const faces = setupFaces(setup, allParts.value);
  return { ...faces, title: capital(faces.summary) };
};
/** A blank's time on the machine in a few words: "Back face up, flip, front face up". */
const howItLies = (b: PlannedBlank) =>
  capital(b.setups.map((s) => `${s.flipBefore === 'none' ? '' : s.flipBefore.kind === 'slideOnPins' ? 'slide along, ' : 'flip, '}${setupFaces(s, allParts.value).summary}`).join(', '));
const setupOps = (keys: string[]) =>
  keys.length ? keys.map((k) => plan.value?.operations.find((o) => o.key === k)?.label.toLowerCase()).join(', ') : 'nothing to cut';
/** The blanks whose setups are on show. */
const openBlanks = ref(new Set<string>());
function toggleBlank(id: string) {
  const next = new Set(openBlanks.value);
  if (!next.delete(id)) next.add(id);
  openBlanks.value = next;
}
const machine = computed(() => store.machine);
/** The largest piece on hand: the project's own, or the machine profile's sheet. */
const stock = computed(() => plan.value?.stock);
const ownStock = computed(() => !!choice.value?.stock);
/** How the parts lie, where it can be said in a few words: all in one row, or all one behind the other. */
const arrangement = computed(() => {
  const placed = blank.value?.setups.at(-1)?.placements ?? [];
  if (placed.length < 2) return '';
  const same = (key: 'x' | 'y') => placed.every((p) => Math.abs(p.origin[key] - placed[0]!.origin[key]) < 0.01);
  return same('y') ? 'Parts side by side' : same('x') ? 'Parts one behind the other' : `${placed.length} parts, packed from the front-left corner`;
});
const inches = computed(() => store.sizeLength);
const mm = computed(() => store.cncLength);

/** A blank's size in a few words: a piece of the user's own, a border of its own. */
const pieceWords = (b: PlannedBlank) => {
  const usual = machine.value ? (machine.value.nesting.edgeMargin ?? b.edgeMargin) : b.edgeMargin;
  return [
    b.piece.leftover ? 'a leftover' : b.piece.own ? 'your piece' : '',
    Math.abs(b.edgeMargin - usual) > 1e-6 ? `${mm.value(b.edgeMargin)} border` : '',
    b.whole ? `the parts take its front ${inches.value(b.minimum.height)}` : '',
    `${yieldOf(b)}% parts`,
  ].filter(Boolean).join(', ');
};

/** How much of a blank is parts, by area (each part as its rectangle), in whole percent. */
const partArea = (b: PlannedBlank) => b.partIds.reduce((sum, id) => { const part = allParts.value.find((p) => p.id === id); return sum + (part ? part.size.width * part.size.height : 0); }, 0);
const yieldOf = (b: PlannedBlank) => Math.round((100 * partArea(b)) / (b.size.width * b.size.height));
/** The job's yield in a line: the parts' share of what goes on the machine, and of the sheets bought. */
const yieldWords = computed(() => {
  const all = blanks.value;
  if (!all.length) return '';
  const parts = all.reduce((sum, b) => sum + partArea(b), 0);
  const onMachine = all.reduce((sum, b) => sum + b.size.width * b.size.height, 0);
  const bought = (plan.value?.sheets ?? []).reduce((sum, s) => sum + (s.sheet ? s.sheets.length * s.sheet.width * s.sheet.height : 0), 0);
  const sheets = (plan.value?.sheets ?? []).reduce((sum, s) => sum + s.sheets.length, 0);
  const pct = (of: number) => Math.round((100 * parts) / of);
  return `Parts are ${pct(onMachine)}% of the stock put on the machine${bought && !plan.value?.sheets.some((s) => s.loose.length) ? `, and ${pct(bought)}% of the ${sheets === 1 ? 'sheet' : `${sheets} sheets`} bought` : ''}.`;
});

/** What is kept together on the stock, and what that costs in pieces. */
const GROUPINGS = [
  { title: 'Tightest: least stock', value: 'tightest' },
  { title: 'Cabinet by cabinet: cut and build one at a time', value: 'cabinet' },
  { title: 'By kind of part: cases, then frames, drawer boxes, fronts', value: 'kind' },
];
function setGrouping(value: string) {
  const p = store.project?.plan;
  if (!p) return;
  if (value === 'cabinet' || value === 'kind') p.grouping = value;
  else delete p.grouping;
}
const groupingWords = computed(() => {
  const job = store.job.job;
  const project = store.project;
  if (!props.editable || !job || !project?.plan.grouping) return '';
  try {
    const cost = jobGroupingCost(project, store.jobShop, job);
    if (!cost) return held.value ? 'It takes effect when you repack what is not cut.' : '';
    const pieces = (n: number) => (n === 1 ? '1 piece' : `${n} pieces`);
    return cost.grouped > cost.tightest ? `Kept together, the parts take ${pieces(cost.grouped)} of stock; the tightest packing takes ${cost.tightest}.` : `Kept together, the parts take no more stock than the tightest packing: ${pieces(cost.grouped)}.`;
  } catch {
    return '';
  }
});

/** Where a smaller border would save a piece of stock: asked only where the pieces can be changed. */
const offers = computed<BorderOffer[]>(() => {
  const job = store.job.job;
  const project = store.project;
  if (!props.editable || !job || !project) return [];
  try {
    return jobBorderOffers(project, store.jobShop, job);
  } catch {
    return [];
  }
});
const offerWords = (offer: BorderOffer) => {
  const pieces = (n: number) => (n === 1 ? 'one piece' : `${n} pieces`);
  const usual = stock.value ? `${inches.value(stock.value.width)} × ${inches.value(stock.value.height)}` : 'usual';
  return offer.to < offer.from
    ? `${offer.label}: with a border of ${mm.value(offer.border)} its parts go on ${pieces(offer.to)}, not ${offer.from}.`
    : `${offer.label}: with a border of ${mm.value(offer.border)} ${offer.biggerFrom === 1 ? 'a blank that is' : 'blanks that are'} now bigger than the ${usual} piece would fit it.`;
};
function take(offer: BorderOffer) {
  if (store.project) takeBorderOffer(store.project.plan, offer);
}
/** The leftovers a blank could be cut from, in place of a piece of its own. */
const leftovers = computed<LeftoverOffer[]>(() => {
  const job = store.job.job;
  const project = store.project;
  if (!props.editable || !job || !project) return [];
  try {
    return jobLeftoverOffers(project, store.jobShop, job);
  } catch {
    return [];
  }
});
const leftoverWords = (offer: LeftoverOffer) => {
  const size = `${inches.value(offer.size.width)} × ${inches.value(offer.size.height)}`;
  return `Blank ${offer.blankIndex}, ${offer.label}: its parts fit on a strip left of the sheet the other pieces are cut from (${size}). Its own piece is then not needed.`;
};
function takeLeftover(offer: LeftoverOffer) {
  if (store.project) takeLeftoverOffer(store.project.plan, offer);
}
/** The layout is kept once a blank is marked cut: what is not cut is repacked only when the user says. */
const held = computed(() => plan.value?.held);
const heldWords = computed(() => {
  const h = held.value;
  if (!h) return '';
  const n = (count: number) => (count === 1 ? '1 blank is' : `${count} blanks are`);
  return `${n(h.cut)} cut${h.waiting ? `; ${h.waiting === 1 ? 'the 1 not yet cut keeps' : `the ${h.waiting} not yet cut keep`} the layout ${h.waiting === 1 ? 'it' : 'they'} had, in case stock is already sawn for ${h.waiting === 1 ? 'it' : 'them'}` : ''}.`;
});
const asking = ref(false);
function repack() {
  asking.value = false;
  if (store.project) repackJob(store.project, store.jobShop);
}
/** The user's own pieces that nothing was put on. */
const unused = computed(() => plan.value?.unusedPieces ?? []);
const unusedWords = (u: { key: string; index: number; label: string }) => {
  const size = store.project?.plan.pieces?.[u.key]?.[u.index]?.size;
  return `${u.label}: your piece ${u.index + 1}${size ? ` (${inches.value(size.width.mm)} × ${inches.value(size.height.mm)})` : ''} is not used: none of the parts left fits on it.`;
};
function dropPiece(u: { key: string; index: number }) {
  if (store.project) removePiece(store.project.plan, u.key, u.index);
}
function setStock(key: 'width' | 'height', value: Length | null) {
  const c = choice.value;
  const m = machine.value;
  if (!c || !value || !m) return;
  // Starts from the machine profile's sheet the first time one side is changed.
  c.stock ??= { width: { ...m.defaultSheet.x }, height: { ...m.defaultSheet.y } };
  c.stock[key] = value;
}
function useProfileStock() {
  if (choice.value) delete choice.value.stock;
}
/** Asked only where the job has a material with grain. */
const anyGrain = computed(() => blanks.value.some((b) => materialOf(b.materialId)?.hasGrain));
function setGrain(grain: 'long' | 'short') {
  if (!choice.value) return;
  if (grain === 'long') delete choice.value.grain;
  else choice.value.grain = grain;
}
</script>

<template>
  <v-card v-if="plan && material" class="pa-5" :variant="blank ? 'tonal' : undefined" :color="blank ? 'primary' : undefined">
    <template v-if="blank">
      <div class="label">{{ blank.piece.own ? 'Stock: your piece' : blank.whole ? 'Stock: the usual piece' : 'Stock needed (smallest that works)' }}</div>
      <div class="size">{{ inches(blank.size.width) }} × {{ inches(blank.size.height) }}</div>
      <div class="material">
        {{ inches(material.nominalThickness.mm) }} {{ material.name }}, one piece<template v-if="arrangement"> · {{ arrangement.toLowerCase() }}</template>
      </div>
      <div class="text-body-2 mt-1">
        {{ mm(Math.round(blank.size.width)) }} × {{ mm(Math.round(blank.size.height)) }} · width (X) × depth (Y) on the machine · measured
        {{ mm(material.measuredThickness.mm) }} thick<template v-if="unmeasured"> (placeholder: measure your sheet before cutting)</template>
      </div>
      <div v-if="blank.whole" class="text-body-2 mt-1">
        The parts are packed from its front-left corner with a border of {{ mm(blank.edgeMargin) }}<template v-if="!blank.piece.own && !ownStock && machine">
          (a {{ inches(machine.defaultSheet.x.mm) }} × {{ inches(machine.defaultSheet.y.mm) }} sheet less the saw cuts)</template>.
      </div>
      <div v-else-if="stock" class="text-body-2 mt-1">
        Cut from stock up to {{ inches(stock.width) }} × {{ inches(stock.height) }}<template v-if="!ownStock && machine">
          (a {{ inches(machine.defaultSheet.x.mm) }} × {{ inches(machine.defaultSheet.y.mm) }} sheet less the saw cuts)</template>. Fits the parts with a border of {{ mm(blank.edgeMargin) }}
        round them, the flip pins and the probe spot.
      </div>
      <BlankCutMark v-if="editable" :blank="blank" class="mt-3" />
      <PieceFields v-if="editable && !blank.held?.cut" :blank="blank" />
    </template>
    <template v-else>
      <PanelTitle icon="setups">Blanks: {{ blanks.length }} pieces of stock</PanelTitle>
      <div
        v-for="b in blanks"
        :key="b.id"
        class="blank-row"
        data-test="blank-row"
        role="button"
        tabindex="0"
        :aria-expanded="openBlanks.has(b.id)"
        @click="toggleBlank(b.id)"
        @keydown.enter="toggleBlank(b.id)"
      >
        <div class="d-flex align-center ga-4">
          <span class="number">{{ b.index }}</span>
          <div class="flex-grow-1">
            <div class="material">
              {{ inches(b.size.width) }} × {{ inches(b.size.height) }} <span class="text-medium-emphasis">· {{ b.label }}<template v-if="pieceWords(b)"> · {{ pieceWords(b) }}</template></span>
            </div>
            <div class="text-body-2 text-medium-emphasis">{{ partNames(b.partIds) }}</div>
          </div>
          <v-chip v-if="b.held?.cut" size="small" color="success" variant="tonal" data-test="blank-is-cut">Cut</v-chip>
          <span class="text-body-2 text-right" :class="b.setups.length > 1 ? 'text-warning' : 'text-medium-emphasis'">{{ howItLies(b) }}</span>
          <v-icon :icon="mdiChevronDown" size="20" class="chevron" :class="{ turned: openBlanks.has(b.id) }" />
        </div>
        <div v-show="openBlanks.has(b.id)" class="detail">
          <div class="text-body-2 text-medium-emphasis mb-2">
            {{ mm(Math.round(b.size.width)) }} × {{ mm(Math.round(b.size.height)) }}, width (X) × depth (Y) on the machine · measured
            {{ mm(b.size.thickness) }} thick<template v-if="materialOf(b.materialId)?.tuneMe.includes('measuredThickness')"> (placeholder)</template><template v-if="b.grainAxis">
              · grain along {{ b.grainAxis === 'y' ? 'the depth (Y)' : 'the width (X)' }}</template>
          </div>
          <template v-for="setup in b.setups" :key="setup.index">
            <div v-if="setup.flipBefore !== 'none' && setup.flipBefore.kind === 'slideOnPins'" class="text-body-2 text-warning">
              Longer than the machine reaches: slide the sheet {{ mm(Math.round(setup.flipBefore.distance)) }} toward the front onto pins; Z is probed again
            </div>
            <div v-else-if="setup.flipBefore !== 'none'" class="text-body-2 text-warning">Flip left to right onto pins; Z is probed again on the new top face</div>
            <div class="text-body-2">
              <span class="font-weight-bold">Setup {{ setup.index }} · {{ facesOf(setup).title }}</span>
              <span v-if="facesOf(setup).mixed" data-test="setup-faces"> · {{ facesOf(setup).detail }}</span>
              <span class="text-medium-emphasis"> · {{ setupOps(setup.operationKeys) }}</span>
            </div>
          </template>
          <BlankCutMark v-if="editable" :blank="b" class="mt-3" />
          <PieceFields v-if="editable && !b.held?.cut" :blank="b" />
        </div>
      </div>
      <div v-if="stock" class="text-caption text-medium-emphasis mt-3">
        Each is the usual piece, {{ inches(stock.width) }} × {{ inches(stock.height) }}<template v-if="!ownStock && machine">
          (a {{ inches(machine.defaultSheet.x.mm) }} × {{ inches(machine.defaultSheet.y.mm) }} sheet less the saw cuts)</template>, put on the
        machine whole with its parts packed from its front-left corner, unless it has a piece of its own; one the machine
        does not take whole is cut to the smallest blank that works. Click a blank for its setups<template v-if="editable"> and its piece</template>.
      </div>
    </template>
    <div v-if="held" class="offer text-body-2 mt-3" data-test="held-layout">
      <div>
        {{ heldWords }}
        <template v-if="!held.stale.length && held.waiting">Change a piece or a border, then repack, to lay them out again.</template>
      </div>
      <div v-for="line in held.stale" :key="line" class="text-warning" data-test="held-stale">{{ line }}</div>
      <v-btn v-if="editable" variant="outlined" size="small" class="mt-2" data-test="repack" @click="asking = true">Repack what is not cut</v-btn>
      <v-dialog v-model="asking" max-width="520">
        <v-card class="pa-5">
          <div class="text-h6 mb-2">Repack what is not cut?</div>
          <div class="text-body-2 mb-4">
            The blanks marked cut stay as they are. Every other part is laid out again from the design as it is now, on the pieces
            and borders as they are now: stock already sawn for the blanks not yet cut may no longer suit.
          </div>
          <div class="d-flex justify-end ga-2">
            <v-btn variant="text" @click="asking = false">Keep the layout</v-btn>
            <v-btn color="primary" variant="flat" data-test="repack-yes" @click="repack">Repack</v-btn>
          </div>
        </v-card>
      </v-dialog>
    </div>
    <div v-for="offer in offers" :key="offer.key" class="offer text-body-2 mt-3" data-test="border-offer">
      <span>{{ offerWords(offer) }} The machine's border is for screws; edge clamps need less.</span>
      <v-btn variant="outlined" size="small" class="ml-2" data-test="take-border-offer" @click="take(offer)">Use {{ mm(offer.border) }}</v-btn>
    </div>
    <div v-for="offer in leftovers" :key="offer.blankId" class="offer text-body-2 mt-3" data-test="leftover-offer">
      <span>{{ leftoverWords(offer) }}</span>
      <v-btn variant="outlined" size="small" class="ml-2" data-test="take-leftover-offer" @click="takeLeftover(offer)">Use it</v-btn>
    </div>
    <div v-for="u in unused" :key="`${u.key}/${u.index}`" class="text-body-2 text-warning mt-3" data-test="unused-piece">
      {{ unusedWords(u) }}
      <v-btn v-if="editable" variant="text" size="small" @click="dropPiece(u)">Take it away</v-btn>
    </div>
    <div v-if="yieldWords" class="text-body-2 text-medium-emphasis mt-3" data-test="yield">{{ yieldWords }}</div>
    <SheetDiagrams :sheets="plan.sheets" />
    <template v-if="editable && choice">
      <v-select
        :model-value="store.project?.plan.grouping ?? 'tightest'"
        :items="GROUPINGS"
        label="Keep together on the stock"
        density="compact"
        hide-details
        class="mt-4 grouping"
        data-test="grouping"
        @update:model-value="setGrouping($event)"
      />
      <div v-if="groupingWords" class="text-body-2 text-medium-emphasis mt-1" data-test="grouping-cost">{{ groupingWords }}</div>
      <div class="text-body-2 mt-4 mb-2">
        The usual piece I put on the machine{{ ownStock ? ' (as measured)' : ' (nominal sheet from the machine profile; planned a saw cut shorter)' }}
      </div>
      <v-row v-if="stock" density="compact" class="stock-fields">
        <v-col cols="6">
          <LengthField
            :model-value="choice.stock?.width ?? machine?.defaultSheet.x ?? null"
            label="Stock width"
            @update:model-value="setStock('width', $event)"
          />
        </v-col>
        <v-col cols="6">
          <LengthField
            :model-value="choice.stock?.height ?? machine?.defaultSheet.y ?? null"
            label="Stock length"
            @update:model-value="setStock('height', $event)"
          />
        </v-col>
      </v-row>
      <v-btn v-if="ownStock" variant="text" size="small" class="mb-2" @click="useProfileStock">Use the machine profile's sheet</v-btn>
      <div v-if="anyGrain" class="d-flex align-center flex-wrap ga-2 mt-1 text-body-2" data-test="usual-grain">
        <span>Its grain runs along its</span>
        <v-btn-toggle :model-value="choice.grain ?? 'long'" mandatory divided density="compact" variant="outlined" @update:model-value="setGrain($event)">
          <v-btn value="long" size="small" data-test="usual-grain-long">Longer side</v-btn>
          <v-btn value="short" size="small" data-test="usual-grain-short">Shorter side</v-btn>
        </v-btn-toggle>
        <span class="text-medium-emphasis">A piece cut across a sheet (32" × 48" from a 4 × 8) has its grain along its shorter side.</span>
      </div>
    </template>
  </v-card>
</template>

<style scoped>
.label {
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.size {
  font-size: 2.6rem;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
}
.material {
  font-size: 1.3rem;
  font-weight: 500;
}
.blank-row {
  padding: 10px 4px;
  border-top: 1px solid rgba(var(--v-theme-on-surface), 0.1);
  cursor: pointer;
}
.blank-row:first-of-type {
  border-top: 0;
}
.blank-row .material {
  font-size: 1.1rem;
}
.number {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  color: rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.16);
}
.detail {
  margin: 8px 0 2px 46px;
}
.chevron {
  transition: transform 0.15s;
}
.chevron.turned {
  transform: rotate(180deg);
}
.stock-fields {
  max-width: 420px;
}
.grouping {
  max-width: 520px;
}
.offer {
  padding: 8px 12px;
  border-radius: 6px;
  background: rgba(var(--v-theme-info), 0.12);
}
</style>
