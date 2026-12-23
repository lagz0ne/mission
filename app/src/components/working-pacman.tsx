// The ESM file: Vite reads the CommonJS one at react-spinners/PacmanLoader as a module object, not the component.
import PacmanLoader from "react-spinners/esm/PacmanLoader";

/** Pacman's radius in px: Pacman is twice this high. style.css uses it for the still picture. */
const size = 8;
const margin = 1;

/**
 * Pacman eating dots beside the work timer, in the colour of .working-pacman. The library's own box is only Pacman;
 * its dots start 4 sizes to the right and move left into the mouth. This box holds them too, so the timer stays put.
 */
export function WorkingPacman() {
  return (
    <PacmanLoader
      aria-hidden
      className="working-pacman shrink-0"
      color="currentColor"
      size={size}
      margin={margin}
      cssOverride={{
        display: "block",
        width: Math.ceil(4 * size + margin + size / 3),
        height: 2 * size,
      }}
    />
  );
}
