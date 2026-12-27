import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "whitespace-nowrap inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[#3b4656] focus:ring-offset-2",
  {
    variants: {
      variant: {
        default:
          "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
        secondary:
          "border-[#2b3440] bg-[#21262d] text-[#c9d1d9]",
        destructive:
          "border-red-500/40 bg-red-500/15 text-red-300",
        outline:
          "border-[#2b3440] bg-transparent text-[#c9d1d9]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
