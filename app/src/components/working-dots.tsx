/** A clockwise trail beside the work timer. Only the whole SVG turns, so the dots stay distinct at rest. */
export function WorkingDots() {
  return (
    <svg
      aria-hidden
      width="18"
      height="18"
      viewBox="0 0 20 20"
      className="working-dots shrink-0"
      fill="currentColor"
    >
      <circle cx="10" cy="2.8" r="2.6" />
      <circle cx="4.82" cy="5" r="2.2" opacity="0.94" />
      <circle cx="2.82" cy="9.5" r="1.85" opacity="0.86" />
      <circle cx="3.76" cy="13.6" r="1.55" opacity="0.76" />
      <circle cx="6.4" cy="16.24" r="1.3" opacity="0.65" />
      <circle cx="9.5" cy="17.18" r="1.05" opacity="0.54" />
      <circle cx="12.34" cy="16.81" r="0.85" opacity="0.43" />
    </svg>
  );
}
