// Public Inspira InteractiveHoverButton and Cult OrganicButton contours adapted
// to bounded, semantic buttons. Source/license details: THIRD_PARTY_NOTICES.md.
import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import "./SolidActionButton.css";

interface SolidActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon?: ReactNode;
  variant?: "interactive" | "organic";
}

function OrganicWall({ ascending = false }: { ascending?: boolean }) {
  return (
    <svg
      className="solid-action-button__wall"
      viewBox="0 0 18 40"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={
          ascending
            ? "M7.101 40H18V0H16C13.594 0 11.4403 1.49249 10.5955 3.74532L0.546698 30.5421C-1.1694 35.1184 2.21356 40 7.101 40Z"
            : "M10.899 0H0V40H2C4.40603 40 6.55968 38.5075 7.4045 36.2547L17.4533 9.45786C19.1694 4.88161 15.7864 0 10.899 0Z"
        }
      />
    </svg>
  );
}

export function SolidActionButton({
  label,
  icon,
  variant = "interactive",
  className = "",
  ...props
}: SolidActionButtonProps) {
  return (
    <button
      {...props}
      type={props.type ?? "button"}
      className={`solid-action-button solid-action-button--${variant} ${className}`}
    >
      {variant === "organic" ? (
        <>
          <span className="solid-action-button__organic-label">{label}</span>
          <OrganicWall />
          <span className="solid-action-button__organic-tail">
            <OrganicWall ascending />
            <span>{icon ?? <ArrowUpRight size={16} aria-hidden="true" />}</span>
          </span>
        </>
      ) : (
        <>
          <span className="solid-action-button__dot" aria-hidden="true" />
          <span className="solid-action-button__front">
            {icon}
            {label}
          </span>
          <span className="solid-action-button__back" aria-hidden="true">
            {label}
            <ArrowRight size={16} />
          </span>
        </>
      )}
    </button>
  );
}
