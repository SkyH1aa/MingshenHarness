// Adapted from shadcn/ui, MIT. See ./SOURCE.md and ./LICENSE.shadcn.
import { ChevronRight } from "lucide-react";
import { type ComponentProps, createContext, type ReactNode, useContext, useState } from "react";

export type TraceStatus = "running" | "error" | "pending";

export function classes(...values: (string | undefined | false)[]) {
  return values.filter(Boolean).join(" ");
}

export function Trace({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="trace" className={classes("ai-trace", className)} {...props} />;
}

export function TraceLine({
  className,
  status,
  ...props
}: ComponentProps<"span"> & { status?: TraceStatus | undefined }) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={classes("ai-trace-line", className)}
      {...props}
    />
  );
}

export function TraceIcon({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="trace-icon"
      aria-hidden="true"
      className={classes("ai-trace-icon", className)}
      {...props}
    />
  );
}

export function TraceTitle({ className, ...props }: ComponentProps<"span">) {
  return (
    <span data-slot="trace-title" className={classes("ai-trace-title", className)} {...props} />
  );
}

export function TraceDescription({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="trace-description"
      className={classes("ai-trace-description", className)}
      {...props}
    />
  );
}

export type TraceCollapsibleProps = Omit<ComponentProps<"details">, "onToggle" | "open"> & {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
};

const DisclosureContext = createContext(false);

// Native disclosure replaces only the upstream Base UI adapter, not the Trace
// composition. Closed output is lazy so a long transcript does not mount every log.
export function TraceCollapsible({
  className,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  children,
  ...props
}: TraceCollapsibleProps) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? localOpen;
  return (
    <details
      data-slot="trace-collapsible"
      className={classes("ai-trace-collapsible", className)}
      open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        const next = event.currentTarget.open;
        if (next === open) return;
        if (controlledOpen === undefined) setLocalOpen(next);
        onOpenChange?.(next);
      }}
      {...props}
    >
      <DisclosureContext.Provider value={open}>{children}</DisclosureContext.Provider>
    </details>
  );
}

export function TraceCollapsibleTrigger({
  className,
  children,
  ...props
}: ComponentProps<"summary">) {
  const open = useContext(DisclosureContext);
  return (
    <summary
      data-slot="trace-collapsible-trigger"
      className={classes("ai-trace-trigger", className)}
      data-expanded={open}
      {...props}
    >
      {children}
      <TraceIcon className="ai-trace-chevron">
        <ChevronRight size={14} />
      </TraceIcon>
    </summary>
  );
}

export type TraceContentProps = ComponentProps<"div"> & { keepMounted?: boolean | undefined };

export function TraceCollapsibleContent({
  className,
  children,
  keepMounted = false,
  ...props
}: TraceContentProps) {
  const open = useContext(DisclosureContext);
  if (!open && !keepMounted) return null;
  return (
    <div data-slot="trace-collapsible-content" className="ai-trace-content" hidden={!open}>
      <div
        data-slot="trace-collapsible-content-inner"
        className={classes("ai-trace-content-inner", className)}
        {...props}
      >
        {children}
      </div>
    </div>
  );
}

export type ElementHeaderProps = ComponentProps<"summary"> & {
  status?: TraceStatus | undefined;
  icon?: ReactNode;
};

export function ElementHeader({ children, status, icon, className, ...props }: ElementHeaderProps) {
  return (
    <TraceCollapsibleTrigger className={classes("ai-element-header", className)} {...props}>
      <TraceLine status={status}>
        {icon != null && <TraceIcon>{icon}</TraceIcon>}
        <TraceTitle>{children}</TraceTitle>
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}
