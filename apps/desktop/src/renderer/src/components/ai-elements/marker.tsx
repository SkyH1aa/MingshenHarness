// Adapted from shadcn/ui, MIT. See ./SOURCE.md and ./LICENSE.shadcn.
import type { ComponentProps } from "react";
import { classes } from "./trace";

export function Marker({
  className,
  variant = "default",
  ...props
}: ComponentProps<"div"> & { variant?: "default" | "separator" | "border" }) {
  return (
    <div
      data-slot="marker"
      data-variant={variant}
      className={classes("ai-marker", className)}
      {...props}
    />
  );
}

export function MarkerIcon({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="marker-icon"
      aria-hidden="true"
      className={classes("ai-marker-icon", className)}
      {...props}
    />
  );
}

export function MarkerContent({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="marker-content"
      className={classes("ai-marker-content", className)}
      {...props}
    />
  );
}
