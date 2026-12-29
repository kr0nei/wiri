import { Cpu } from "lucide-react";

interface ModelNoteProps {
  model: string | null;
}

/** Shows which model generated an answer at the bottom of the answer card. */
export function ModelNote({ model }: ModelNoteProps) {
  const value = model?.trim();
  if (!value) return null;
  return (
    <div className="paper-model" title={`Model: ${value}`}>
      <Cpu size={11} strokeWidth={1.9} aria-hidden="true" />
      <span className="paper-model__label">Model</span>
      <span className="paper-model__value">{value}</span>
    </div>
  );
}
