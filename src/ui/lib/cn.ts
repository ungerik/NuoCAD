// Adapted from pingdotgg/t3code apps/web/src/lib/utils.ts at 76143fe6955ccdf69291a425d65910d0c06019c3
// (MIT License; see NOTICE and ATTRIBUTION.md).

import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

// Register dense CAD/UI font sizes so tailwind-merge treats text-2xs..5xs as font sizes rather than colors.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["2xs", "3xs", "4xs", "5xs"],
    },
  },
});

export function cn(...inputs: CxOptions): string {
  return twMerge(cx(inputs));
}
