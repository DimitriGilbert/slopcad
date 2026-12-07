/**
 * The getting-started sketch hint card — the viewport HUD's bottom-center
 * transient teaching card, carved verbatim from the complete workbench
 * composition as an element factory (the `rail-slot-defaults` pattern:
 * called during the composition's render, so the per-render identity of
 * everything it closes over is exactly what the inline binding had).
 *
 * The composition owns the card's ONE visibility truth (`sketchHintOpen`)
 * and hands it only the three verbs the card's buttons run; every
 * `data-testid` declaration moves verbatim.
 */

import type { ReactElement } from "react";
import { PencilLine, X } from "lucide-react";
import {
  KeyCap,
  ToolButton,
  ToolGroup,
} from "@slopcad/ui/components/cockpit/tool-button";

/** The three verbs the card's buttons run. */
export interface SketchHintCardInput {
  /** Dismisses the hint (persists per browser). */
  readonly onDismiss: () => void;
  /** Enters the sketch workspace (the taught first step). */
  readonly onEnterSketch: () => void;
  /** Opens the box primitive dialog (the taught sketch-free path). */
  readonly onAddBox: () => void;
}

/**
 * The one transient teaching card: start a sketch, or skip the sketch
 * with a primitive. BOTTOM CENTER of the viewport HUD; the composition
 * renders it only while the hint is open.
 */
export function sketchHintCard({
  onAddBox,
  onDismiss,
  onEnterSketch,
}: SketchHintCardInput): ReactElement {
  return (
    <div className="pointer-events-auto" data-testid="workbench-sketch-hint">
      {/* The card is a floating surface, so it is the `overlay` rung with
          the scheme-tinted overlay shadow — not an amber-edged
          translucent plate with a black drop. It used to be bordered,
          washed, icon-tinted AND word-tinted in the signal colour: four
          accents on one transient card, while the armed tool had to make
          do with the same hue. It now keeps NONE of them: the last one
          was the taught verb, tinted amber mid-sentence, and the accent
          rule has no entry for a word in prose — it has the armed tool,
          the selected entity and one confirming action. A verb this card
          is teaching is emphasised the way prose emphasises, in the
          instrument's own ink. */}
      <div className="flex items-start gap-(--gap-group) rounded-md border border-rule-strong bg-overlay px-3 py-2 shadow-overlay">
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm border border-rule bg-well ink-dim"
        >
          <PencilLine className="size-3.5" />
        </span>
        {/* The prose column is BOUNDED: left to `w-max` the card grew to
            the stage's full width and pushed its own verbs under the view
            strip at 1280. A teaching card is a paragraph, not a banner. */}
        <div className="min-w-0 max-w-[22rem]">
          <p className="text-ui ink">
            Start a sketch to build geometry — draw a profile, then{" "}
            <span className="font-medium ink">Extrude</span>.
          </p>
          <p className="mt-0.5 text-label ink-dim">
            The guide plate is your starter document. Or press{" "}
            <KeyCap>Ctrl+K</KeyCap> and run “Sketch workspace” — or skip the
            sketch with a primitive (“Add a box”, sphere, cylinder, cone).
          </p>
        </div>
        <ToolGroup
          className="shrink-0"
          label="Getting started"
          separated={false}
        >
          <ToolButton
            data-testid="workbench-sketch-hint-start"
            onClick={onEnterSketch}
            size="sm"
          >
            Start a sketch
          </ToolButton>
          <ToolButton
            data-testid="workbench-sketch-hint-primitive"
            onClick={onAddBox}
            size="sm"
          >
            Add a box
          </ToolButton>
          <ToolButton
            aria-label="Dismiss the getting-started hint"
            className="w-(--control-h) justify-center px-0"
            data-testid="workbench-sketch-hint-dismiss"
            onClick={onDismiss}
            size="sm"
            title="Dismiss"
          >
            <X />
          </ToolButton>
        </ToolGroup>
      </div>
    </div>
  );
}
