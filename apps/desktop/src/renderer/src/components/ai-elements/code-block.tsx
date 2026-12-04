// Adapted from shadcn/ui, MIT. See ./SOURCE.md and ./LICENSE.shadcn.
import type { ComponentProps } from "react";
import { classes } from "./trace";

export function CodeBlock({
  className,
  variant = "default",
  size = "default",
  ...props
}: ComponentProps<"div"> & {
  variant?: "default" | "destructive";
  size?: "default" | "sm";
}) {
  return (
    <div
      data-slot="code-block"
      data-variant={variant}
      data-size={size}
      className={classes("ai-code-block", className)}
      {...props}
    />
  );
}

export function CodeBlockContent({
  className,
  children,
  wrap = false,
  ...props
}: ComponentProps<"pre"> & { wrap?: boolean }) {
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap || undefined}
      dir="ltr"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable raw output needs keyboard scrolling, matching the upstream CodeBlock.
      tabIndex={0}
      className={classes("ai-code-block-content", className)}
      {...props}
    >
      <code data-slot="code-block-code">{children}</code>
    </pre>
  );
}
