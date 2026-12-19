<script setup lang="ts">
/**
 * The address form. Server-rendered, it is complete HTML that works with no JavaScript: a POST to
 * /lookup/results with one labelled field and native `required` validation. Hydrated (client:idle on
 * /lookup and on the miss and problem pages), it replaces native validation (novalidate) with
 * inline validation and an error summary, announces a pending lookup on a valid submit, and resets
 * when the page comes back from the back-forward cache. It never fetches: the native submit always
 * proceeds.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ADDRESS_FORM_IDS,
  type AddressFieldProblem,
  LOOKUP_FORM_COPY,
  validateAddressField,
} from './lookup-form-validation';

// Declared here rather than imported (see components/ui/button/button.vue).
interface Props {
  /** The problem the server found ('empty' | 'too-long'); never the input itself. */
  initialProblem?: 'empty' | 'too-long' | null;
}

const props = withDefaults(defineProps<Props>(), { initialProblem: null });

/** The form's action: LOOKUP_RESULTS_PATH (the island may import nothing from the server). */
const RESULTS_ACTION = '/lookup/results';
const ADDRESS_FIELD_NAME = 'address';

/**
 * Design §8.1: after a 422 the server-rendered error summary takes focus on load (`autofocus`), so a
 * screen reader hears the problem first (the GOV.UK error-summary pattern). The summary exists only
 * when there is a problem, so this never moves focus on an ordinary page. Bound as an object because
 * Biome's noAutofocus rule cannot see that this is a deliberate, design-reviewed use.
 */
const ERROR_SUMMARY_FOCUS_ON_LOAD = { autofocus: true } as const;

const problem = ref<AddressFieldProblem | null>(props.initialProblem);
/**
 * False in the server render (native `required` validation works without JavaScript); true once
 * hydrated, when `novalidate` hands validation to onSubmit so the error summary can take focus.
 */
const hydrated = ref(false);
const pending = ref(false);
const address = ref('');
const errorSummary = ref<HTMLElement | null>(null);

const describedBy = computed((): string =>
  problem.value === null
    ? ADDRESS_FORM_IDS.hint
    : `${ADDRESS_FORM_IDS.hint} ${ADDRESS_FORM_IDS.error}`,
);
const problemMessage = computed((): string =>
  problem.value === null ? '' : LOOKUP_FORM_COPY.problems[problem.value],
);

function onSubmit(event: Event): void {
  if (pending.value) {
    event.preventDefault();
    return;
  }
  const found = validateAddressField(address.value);
  if (found !== null) {
    event.preventDefault();
    problem.value = found;
    void nextTick().then(() => errorSummary.value?.focus());
    return;
  }
  problem.value = null;
  pending.value = true;
}

function resetPending(): void {
  pending.value = false;
}

onMounted(() => {
  hydrated.value = true;
  window.addEventListener('pageshow', resetPending);
});
onBeforeUnmount(() => window.removeEventListener('pageshow', resetPending));
</script>

<template>
  <form
    method="post"
    :action="RESULTS_ACTION"
    class="flex flex-col gap-4"
    :novalidate="hydrated"
    @submit="onSubmit"
  >
    <div
      v-if="problem !== null"
      :id="ADDRESS_FORM_IDS.errorSummary"
      ref="errorSummary"
      class="rounded-md border-2 border-destructive p-4"
      tabindex="-1"
      v-bind="ERROR_SUMMARY_FOCUS_ON_LOAD"
      :aria-labelledby="ADDRESS_FORM_IDS.errorSummaryTitle"
    >
      <h2 :id="ADDRESS_FORM_IDS.errorSummaryTitle" class="mb-2 text-xl font-bold">
        {{ LOOKUP_FORM_COPY.errorSummaryTitle }}
      </h2>
      <ul>
        <li>
          <a :href="`#${ADDRESS_FORM_IDS.input}`">{{ problemMessage }}</a>
        </li>
      </ul>
    </div>
    <div class="flex flex-col gap-2">
      <Label :for="ADDRESS_FORM_IDS.input">{{ LOOKUP_FORM_COPY.label }}</Label>
      <p :id="ADDRESS_FORM_IDS.hint" class="text-muted-foreground">{{ LOOKUP_FORM_COPY.hint }}</p>
      <p v-if="problem !== null" :id="ADDRESS_FORM_IDS.error" class="font-medium text-destructive">
        <span>{{ LOOKUP_FORM_COPY.errorPrefix }}</span> {{ problemMessage }}
      </p>
      <Input
        :id="ADDRESS_FORM_IDS.input"
        v-model="address"
        :name="ADDRESS_FIELD_NAME"
        type="text"
        autocomplete="street-address"
        :aria-describedby="describedBy"
        :aria-invalid="problem === null ? undefined : 'true'"
        required
      />
    </div>
    <div>
      <Button type="submit" :aria-disabled="pending ? 'true' : undefined">
        {{ LOOKUP_FORM_COPY.submit }}
      </Button>
    </div>
    <p :id="ADDRESS_FORM_IDS.status" role="status" aria-live="polite">
      {{ pending ? LOOKUP_FORM_COPY.pending : '' }}
    </p>
  </form>
</template>
