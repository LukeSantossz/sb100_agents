/**
 * The assistant's avatar: a flat pale green disc with two dark eyes and a sprout on
 * top. Its state comes only from the request flow and the composer, never from a
 * timer, and each state has its own eye shape, so none depends on colour alone.
 */
export type AgentState = "idle" | "attentive" | "processing" | "done" | "error";

interface Eyes {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Distance from the left eye's x to the right eye's x. */
  gap: number;
}

// The left eye's box in the 48-unit view box; the right one sits `gap` units over.
const EYES: Record<Exclude<AgentState, "done">, Eyes> = {
  idle: { x: 18, y: 23, width: 3.2, height: 8, gap: 8.8 },
  attentive: { x: 18, y: 25, width: 3.2, height: 9, gap: 8.8 },
  processing: { x: 16.5, y: 25.5, width: 3.2, height: 4, gap: 8.8 },
  error: { x: 16.5, y: 26.5, width: 6, height: 2.4, gap: 9 },
};

function Eye({ eyes, offset }: { eyes: Eyes; offset: number }) {
  const radius = Math.min(eyes.width, eyes.height) / 2;
  return (
    <rect
      x={eyes.x + offset}
      y={eyes.y}
      width={eyes.width}
      height={eyes.height}
      rx={radius}
    />
  );
}

export default function AgentHead({ state }: { state: AgentState }) {
  return (
    <svg
      className="agent-head"
      data-state={state}
      viewBox="0 0 48 48"
      width="40"
      height="40"
      aria-hidden="true"
      focusable="false"
    >
      <g className="agent-sprout">
        <path className="agent-stem" d="M24 13V8" />
        <path d="M24.4 8.8c1.2-2.9 3.6-4.3 7-4.1-.5 3.1-3.1 4.6-7 4.1Z" />
        <path d="M23.6 9.6c-.9-2.2-2.8-3.3-5.4-3.2.4 2.4 2.4 3.6 5.4 3.2Z" />
      </g>
      <circle className="agent-body" cx="24" cy="27" r="15" />
      <g className="agent-eyes">
        {state === "done" ? (
          // Answered: the eyes close into two arcs, the one state drawn with strokes.
          <>
            <path d="M17.2 28.6c.9-2.6 3.9-2.6 4.8 0" />
            <path d="M26 28.6c.9-2.6 3.9-2.6 4.8 0" />
          </>
        ) : (
          <>
            <Eye eyes={EYES[state]} offset={0} />
            <Eye eyes={EYES[state]} offset={EYES[state].gap} />
          </>
        )}
      </g>
    </svg>
  );
}
