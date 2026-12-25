interface WiriMarkProps {
  size?: number;
  className?: string;
  title?: string;
  /** Accent colour for the trailing dot; defaults to the stroke colour. */
  dotColor?: string;
}

/**
 * Wiri's original "whirl" mark: a looping w-like stroke and dot. Deliberately not a
 * waveform or five-bar glyph — it is Wiri's own identity across the HUD, paper cards,
 * settings chrome, and app icon.
 */
export function WiriMark({ size = 20, className, title, dotColor }: WiriMarkProps) {
  return (
    <svg
      width={size}
      height={Math.round((size * 500) / 660)}
      viewBox="190 230 660 500"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <path
        d="M260 346 C 260 520, 360 632, 470 632 C 566 632, 612 542, 588 450 C 562 358, 446 352, 424 446 C 398 556, 494 674, 636 646 C 716 630, 764 550, 768 438"
        stroke="currentColor"
        strokeWidth="92"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="772" cy="312" r="56" fill={dotColor ?? "currentColor"} />
    </svg>
  );
}

interface WaveformProps {
  active?: boolean;
  compact?: boolean;
  tone?: "cream" | "warm";
  bars?: 4 | 5 | 7;
  className?: string;
}

const BAR_HEIGHTS: Record<number, number[]> = {
  7: [36, 58, 82, 100, 84, 58, 38],
  5: [46, 76, 100, 78, 48],
  4: [52, 88, 100, 64],
};

/** Wiri's live/working waveform: a seven-bar centre-weighted ripple (not the Wiri mark). */
export function Waveform({
  active = true,
  compact = false,
  tone = "cream",
  bars = compact ? 4 : 7,
  className,
}: WaveformProps) {
  const heights = BAR_HEIGHTS[bars] ?? BAR_HEIGHTS[7];
  return (
    <span
      className={`waveform waveform--${tone}${active ? " is-active" : " is-paused"}${compact ? " waveform--compact" : ""}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      {heights.map((height, index) => (
        <span
          key={index}
          className="waveform__bar"
          style={{
            height: `${height}%`,
            animationDelay: `${index * 85}ms`,
          }}
        />
      ))}
    </span>
  );
}
