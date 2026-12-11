<script setup lang="ts">
import { Label } from 'reka-ui';
import { computed } from 'vue';
import { cn } from '@/lib/utils';

// reka-ui's LabelProps, declared here rather than imported (see button.vue).
interface Props {
  /** The id of the control this label names. */
  for?: string;
  as?: string;
  asChild?: boolean;
  class?: string;
}

const props = defineProps<Props>();

// Only the props actually set are passed on: with exactOptionalPropertyTypes, reka-ui's optional
// props do not accept an explicit undefined.
const delegatedProps = computed((): Readonly<Record<string, unknown>> => {
  const { class: _omittedClass, ...rest } = props;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
});
</script>

<template>
  <Label
    data-slot="label"
    v-bind="delegatedProps"
    :class="
      cn(
        'flex items-center gap-2 font-medium leading-snug select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        props.class,
      )
    "
  >
    <slot />
  </Label>
</template>
