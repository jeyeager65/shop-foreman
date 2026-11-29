<script setup lang="ts">
/**
 * Whether one blank is cut, with the button that marks it, on Plan and on Cut. Marking a blank cut keeps the
 * job's layout from then on: that blank for good, the others until the user repacks what is left.
 */
import { mdiCheck } from '@mdi/js';
import { computed } from 'vue';
import { markBlanksCut, unmarkBlankCut } from '@/job/batch';
import type { PlannedBlank } from '@/model';
import { useAppStore } from '@/stores/app';

const props = defineProps<{ blank: PlannedBlank }>();
const store = useAppStore();
const cut = computed(() => props.blank.held?.cut);
const day = computed(() => (cut.value ? new Date(cut.value).toLocaleDateString() : ''));

function mark() {
  const job = store.job.job;
  if (!job || !store.project) return;
  markBlanksCut(store.project, job.plan.blanks, [...job.parts, ...job.cabinetParts], [props.blank.id], job.batch?.name ?? 'Everything', new Date().toISOString());
}
function unmark() {
  if (store.project) unmarkBlankCut(store.project, props.blank);
}
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-2 text-body-2" data-test="blank-cut" @click.stop @keydown.stop>
    <template v-if="cut">
      <v-chip size="small" color="success" variant="tonal" :prepend-icon="mdiCheck">Cut {{ day }}</v-chip>
      <span class="text-medium-emphasis">It stays as it was laid out.</span>
      <v-btn variant="text" size="small" data-test="unmark-blank-cut" @click="unmark">Not cut after all</v-btn>
    </template>
    <template v-else>
      <v-btn variant="tonal" size="small" :prepend-icon="mdiCheck" data-test="mark-blank-cut" @click="mark">Mark this blank as cut</v-btn>
      <span v-if="blank.held" class="text-medium-emphasis">Kept as it was laid out until you repack.</span>
    </template>
  </div>
</template>
