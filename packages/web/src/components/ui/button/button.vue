<script setup lang="ts">
import { Primitive } from 'reka-ui';
import { cn } from '@/lib/utils';
import { type ButtonVariants, buttonVariants } from '.';

// Prop types are declared here, not imported: Vue's SFC compiler resolves imported types through
// `require('typescript')`, which finds the root TypeScript 7 (no compiler API) and fails.
interface Props {
  /** The element or component rendered (reka-ui Primitive). */
  as?: string;
  asChild?: boolean;
  variant?: ButtonVariants['variant'];
  size?: ButtonVariants['size'];
  /** `button` by default, so a button inside a form never submits by accident. */
  type?: 'button' | 'submit' | 'reset';
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  as: 'button',
  type: 'button',
});
</script>

<template>
  <Primitive
    data-slot="button"
    :data-variant="props.variant"
    :data-size="props.size"
    :as="props.as"
    :as-child="props.asChild"
    :type="props.as === 'button' ? props.type : undefined"
    :class="cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)"
  >
    <slot />
  </Primitive>
</template>
