<script setup lang="ts">
/**
 * What is put on the machine for one blank, on Plan: the usual piece, or a piece of the user's own (its size
 * as it lies on the machine and which way its grain runs), and the
 * border kept clear at its edges where it is not the machine's. Only what is chosen is stored
 * (`PlanChoices.pieces`).
 */
import { computed } from 'vue';
import LengthField from '@/components/LengthField.vue';
import type { Length, PlannedBlank } from '@/model';
import { LEAST_BORDER, borderOf, pieceChoice, setPiece } from '@/plan';
import { useAppStore } from '@/stores/app';

const props = defineProps<{ blank: PlannedBlank }>();

const store = useAppStore();
const plan = computed(() => store.project?.plan);
const choice = computed(() => (plan.value ? pieceChoice(plan.value, props.blank.piece.key, props.blank.piece.index) : undefined));
const own = computed(() => !!choice.value?.size);
const grained = computed(() => store.materials.find((m) => m.id === props.blank.materialId)?.hasGrain ?? false);
const machine = computed(() => store.machine);
const usualBorder = computed(() => (machine.value ? borderOf(machine.value) : props.blank.edgeMargin));
const border = computed<Length>(() => choice.value?.border ?? { mm: props.blank.edgeMargin, unit: 'mm' });
const inches = computed(() => store.sizeLength);
const mm = computed(() => store.cncLength);

const change = (to: Parameters<typeof setPiece>[3]) => plan.value && setPiece(plan.value, props.blank.piece.key, props.blank.piece.index, to);

/** A piece of the user's own starts as the usual piece, its longer side front to back. */
function setOwn(on: boolean) {
  const stock = store.job.job?.plan.stock;
  change((piece) => {
    if (!on) delete piece.size;
    else if (!piece.size && stock) {
      piece.size = { width: { mm: Math.min(stock.width, stock.height), unit: 'in' }, height: { mm: Math.max(stock.width, stock.height), unit: 'in' } };
    }
  });
}
function setSize(key: 'width' | 'height', value: Length | null) {
  if (value && value.mm > 0) change((piece) => piece.size && (piece.size[key] = value));
}
/** The axis the piece's grain runs along: as chosen, or its longer side's. */
const grain = computed(() => choice.value?.grain ?? (choice.value?.size && choice.value.size.width.mm > choice.value.size.height.mm ? 'x' : 'y'));
const setGrain = (axis: 'x' | 'y') => change((piece) => (piece.grain = axis));
const setLeftover = (on: boolean) =>
  change((piece) => {
    if (on) piece.leftover = true;
    else delete piece.leftover;
  });
/** The machine's border is not stored; one smaller than the cut needs is brought up to it. */
function setBorder(value: Length | null) {
  change((piece) => {
    if (!value || Math.abs(value.mm - usualBorder.value) < 1e-6) delete piece.border;
    else piece.border = { ...value, mm: Math.max(LEAST_BORDER, value.mm) };
  });
}
/** Of a piece of the user's own: how much of it the parts take, and what is left behind them. */
const left = computed(() => Math.max(0, props.blank.size.height - props.blank.minimum.height));
</script>

<template>
  <div class="piece-fields" data-test="piece-fields" @click.stop @keydown.stop>
    <div class="text-body-2 font-weight-bold mb-2">The piece on the machine</div>
    <v-btn-toggle :model-value="own ? 'own' : 'usual'" mandatory divided density="compact" variant="outlined" class="mb-3" @update:model-value="setOwn($event === 'own')">
      <v-btn value="usual" size="small" data-test="piece-usual">The usual piece</v-btn>
      <v-btn value="own" size="small" data-test="piece-own">A piece of my own</v-btn>
    </v-btn-toggle>
    <v-row v-if="own && choice?.size" density="compact">
      <v-col cols="6" sm="4"><LengthField :model-value="choice.size.width" label="Across (X)" data-test="piece-width" @update:model-value="setSize('width', $event)" /></v-col>
      <v-col cols="6" sm="4"><LengthField :model-value="choice.size.height" label="Front to back (Y)" data-test="piece-height" @update:model-value="setSize('height', $event)" /></v-col>
      <v-col v-if="grained" cols="12" sm="4" class="d-flex align-center ga-2">
        <span class="text-body-2">Grain</span>
        <v-btn-toggle :model-value="grain" mandatory divided density="compact" variant="outlined" @update:model-value="setGrain($event)">
          <v-btn value="x" size="small" data-test="piece-grain-x">Across</v-btn>
          <v-btn value="y" size="small" data-test="piece-grain-y">Front to back</v-btn>
        </v-btn-toggle>
      </v-col>
    </v-row>
    <v-checkbox
      v-if="own"
      :model-value="!!choice?.leftover"
      label="A leftover I already have: not bought"
      density="compact"
      hide-details
      class="mb-1"
      data-test="piece-leftover"
      @update:model-value="setLeftover(!!$event)"
    />
    <div v-if="blank.whole" class="text-body-2 text-medium-emphasis mb-3" data-test="piece-left">
      The whole piece goes on the machine, its front-left corner the job's zero. The parts take its front {{ inches(blank.minimum.height) }}<template v-if="left > 1">;
        {{ inches(blank.size.width) }} × {{ inches(left) }} is left behind them</template>.
    </div>
    <div v-else class="text-body-2 text-medium-emphasis mb-3">
      The machine does not take the usual piece whole: this blank is cut from it, the smallest that works.
    </div>
    <v-row density="compact" class="align-center">
      <v-col cols="6" sm="4"><LengthField :model-value="border" label="Border" default-unit="mm" data-test="piece-border" @update:model-value="setBorder" /></v-col>
      <v-col cols="12" sm="8" class="text-body-2 text-medium-emphasis">
        Kept clear of parts at the piece's edges, for what holds it down: less for edge clamps, more for screws.
        <template v-if="choice?.border">
          The machine's is {{ mm(usualBorder) }}.
          <v-btn variant="text" size="x-small" data-test="piece-border-usual" @click="setBorder(null)">Use it</v-btn>
        </template>
      </v-col>
    </v-row>
  </div>
</template>

<style scoped>
.piece-fields {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed rgba(var(--v-theme-on-surface), 0.16);
  cursor: default;
  max-width: 720px;
}
</style>
