<script setup lang="ts">
import { cn } from '@/lib/utils';

// Declared here rather than imported (see button.vue).
const props = defineProps<{
  class?: string;
}>();

const modelValue = defineModel<string | number>();
</script>

<template>
  <input
    v-model="modelValue"
    data-slot="input"
    :class="
      cn(
        'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-input bg-background text-foreground min-h-11 w-full min-w-0 rounded-md border px-3 py-2 text-base transition-[color,box-shadow] outline-hidden file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        'aria-invalid:border-destructive',
        props.class,
      )
    "
  />
</template>
