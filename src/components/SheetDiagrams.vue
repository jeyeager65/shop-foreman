<script setup lang="ts">
/**
 * How the blanks' pieces come out of the sheets their materials are bought in, on Plan: a drawing of each
 * bought sheet with the piece for each blank on it and the strips left over, its length (the grain) up the page.
 */
import { computed } from 'vue';
import type { SheetPlan } from '@/model';
import { useAppStore } from '@/stores/app';

const props = defineProps<{ sheets: SheetPlan[] }>();
const store = useAppStore();
const inches = computed(() => store.sizeLength);
/** Only materials sold in sheets, with something cut from one. */
const shown = computed(() => props.sheets.filter((s) => s.sheet && s.sheets.length));
const loose = computed(() => props.sheets.filter((s) => s.loose.length));
const blankNumber = (id: string) => store.job.job?.plan.blanks.find((b) => b.id === id)?.index ?? id;
/** Pixels a millimetre: a 96" sheet is 220 px up the page. */
const SCALE = 220 / 2440;
const px = (mm: number) => Math.round(mm * SCALE * 10) / 10;
</script>

<template>
  <div v-if="shown.length || loose.length" class="mt-4" data-test="sheet-diagrams" @click.stop>
    <div class="text-body-2 font-weight-bold">Out of the bought sheets</div>
    <div class="text-body-2 text-medium-emphasis mb-2">Each piece is numbered as its blank, with a saw cut between pieces; a sheet's grain runs up the page, and what is left of it is dashed.</div>
    <div class="d-flex flex-wrap ga-6">
    <div v-for="plan in shown" :key="plan.materialId" class="mb-3" data-test="sheet-plan">
      <div class="text-body-2 mb-2">
        {{ plan.label }}: {{ plan.sheets.length === 1 ? '1 sheet' : `${plan.sheets.length} sheets` }} of {{ inches(plan.sheet!.width) }} × {{ inches(plan.sheet!.height) }}
      </div>
      <div class="d-flex flex-wrap ga-4">
        <figure v-for="(sheet, n) in plan.sheets" :key="n" class="sheet">
          <svg :width="px(plan.sheet!.width) + 2" :height="px(plan.sheet!.height) + 2" role="img" :aria-label="`${plan.label}, sheet ${n + 1}`">
            <g transform="translate(1,1)">
              <rect :width="px(plan.sheet!.width)" :height="px(plan.sheet!.height)" class="board" />
              <g v-for="strip in sheet.left" :key="`${strip.at.x},${strip.at.y}`">
                <rect :x="px(strip.at.x)" :y="px(plan.sheet!.height - strip.at.y - strip.size.height)" :width="px(strip.size.width)" :height="px(strip.size.height)" class="left" />
              </g>
              <g v-for="piece in sheet.pieces" :key="piece.blankId">
                <rect :x="px(piece.at.x)" :y="px(plan.sheet!.height - piece.at.y - piece.size.height)" :width="px(piece.size.width)" :height="px(piece.size.height)" class="piece" />
                <text :x="px(piece.at.x + piece.size.width / 2)" :y="px(plan.sheet!.height - piece.at.y - piece.size.height / 2)" class="number">{{ piece.index }}</text>
              </g>
            </g>
          </svg>
          <figcaption class="text-caption text-medium-emphasis">
            Sheet {{ n + 1 }}: {{ sheet.pieces.map((p) => `${p.index}: ${inches(p.size.width)} × ${inches(p.size.height)}`).join(' · ') }}
            <template v-if="sheet.left.length"><br />Left: {{ sheet.left.map((s) => `${inches(s.size.width)} × ${inches(s.size.height)}`).join(', ') }}</template>
          </figcaption>
        </figure>
      </div>
 </div>
    </div>
    <div v-for="plan in loose" :key="`loose-${plan.materialId}`" class="text-body-2 text-medium-emphasis" data-test="sheet-loose">
      {{ plan.label }}: blank{{ plan.loose.length === 1 ? '' : 's' }} {{ plan.loose.map(blankNumber).join(', ') }}
      {{ plan.sheet ? (plan.loose.length === 1 ? 'is bigger than a sheet, or its grain does not fit one' : 'are bigger than a sheet, or their grain does not fit one') : 'come from a material not sold in sheets' }}:
      bought as {{ plan.loose.length === 1 ? 'a piece of its' : 'pieces of their' }} own size.
    </div>
  </div>
</template>

<style scoped>
.sheet {
  margin: 0;
  max-width: 240px;
}
.board {
  fill: rgba(var(--v-theme-on-surface), 0.04);
  stroke: rgba(var(--v-theme-on-surface), 0.4);
}
.piece {
  fill: rgba(var(--v-theme-primary), 0.22);
  stroke: rgb(var(--v-theme-primary));
}
.left {
  fill: rgba(var(--v-theme-success), 0.14);
  stroke: rgba(var(--v-theme-success), 0.6);
  stroke-dasharray: 3 3;
}
.number {
  fill: rgb(var(--v-theme-on-surface));
  font-size: 13px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
</style>
