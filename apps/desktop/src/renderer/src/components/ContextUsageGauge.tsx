import "./ContextUsageGauge.css";

// Arc geometry adapted from Inspira UI AnimatedCircularProgressBar.vue (MIT).
// The upstream source and Magic UI credit are listed in THIRD_PARTY_NOTICES.md.
const circumference = 2 * Math.PI * 45;

export function ContextUsageGauge({
  percent,
  label,
  motion,
}: {
  percent: number;
  label: string;
  motion: boolean;
}) {
  const value = Math.max(0, Math.min(100, percent));
  const dash = (part: number) => `${(circumference * part) / 100} ${circumference}`;
  return (
    <>
      <meter
        className="visually-hidden"
        aria-label={label}
        aria-valuetext={`${percent}%`}
        value={value}
        min={0}
        max={100}
      />
      <svg
        className="context-usage-gauge"
        data-motion={motion ? "auto" : "off"}
        width="44"
        height="44"
        viewBox="0 0 100 100"
        fill="none"
        strokeWidth="7"
        strokeLinecap="round"
        aria-hidden="true"
        focusable="false"
      >
        {value < 90 && (
          <circle
            className="context-usage-gauge__rest"
            cx="50"
            cy="50"
            r="45"
            strokeDasharray={dash(90 - value)}
          />
        )}
        {value > 0 && (
          <circle
            className="context-usage-gauge__used"
            cx="50"
            cy="50"
            r="45"
            strokeDasharray={dash(value)}
          />
        )}
      </svg>
    </>
  );
}
