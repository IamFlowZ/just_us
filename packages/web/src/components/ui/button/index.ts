// Copied from shadcn-vue 2.9.0 (`npx shadcn-vue@2.9.0 add button`, new-york style) and adapted
// (M2-04 design §4.3): solid focus ring (contrast-tested pair ring/background), hover states that
// keep the tested token pairs instead of translucent fills, destructive text from its token,
// `outline-hidden` so forced-colors mode keeps a visible outline, and 24 px minimum targets (2.5.8).
import { cva, type VariantProps } from 'class-variance-authority';

export { default as Button } from './button.vue';

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-hidden focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:underline underline-offset-4',
        destructive:
          'bg-destructive text-destructive-foreground hover:underline underline-offset-4',
        outline:
          'border border-input bg-background text-foreground hover:bg-accent hover:text-accent-foreground',
        secondary: 'bg-secondary text-secondary-foreground hover:underline underline-offset-4',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        link: 'text-link underline underline-offset-4',
      },
      size: {
        default: 'min-h-11 px-4 py-2 has-[>svg]:px-3',
        sm: 'min-h-9 gap-1.5 px-3 has-[>svg]:px-2.5',
        lg: 'min-h-12 px-6 has-[>svg]:px-4',
        icon: 'size-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;
