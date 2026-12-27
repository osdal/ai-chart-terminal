import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3b4656] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border border-[#f0b90b] bg-[#f0b90b] font-semibold text-[#0d1117] shadow-none hover:border-[#d9a70a] hover:bg-[#d9a70a]",
        destructive:
          "border border-red-500/60 bg-[#b42318] text-white shadow-none hover:border-red-400 hover:bg-[#d92d20]",
        outline:
          "border border-[#2b3440] bg-transparent text-[#c9d1d9] hover:border-[#3b4656] hover:bg-[#21262d] hover:text-[#e6edf3]",
        secondary:
          "border border-[#2b3440] bg-[#21262d] text-[#e6edf3] hover:bg-[#2b3440]",
        ghost:
          "border border-transparent text-[#c9d1d9] hover:bg-[#21262d] hover:text-[#e6edf3]",
        link:
          "border border-transparent text-[#e6edf3] underline-offset-4 hover:underline",
      },
      size: {
        default: "min-h-9 px-4 py-2",
        sm: "min-h-8 rounded-md px-3 text-xs",
        lg: "min-h-10 rounded-md px-8",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
