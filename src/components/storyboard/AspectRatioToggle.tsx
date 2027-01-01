import { ASPECT_RATIOS, type AspectRatioKey } from "@/lib/storyboard/constants";
import { cn } from "@/lib/utils";

interface AspectRatioToggleProps {
  current: AspectRatioKey;
  onChange: (ratio: AspectRatioKey) => void;
}

export function AspectRatioToggle({ current, onChange }: AspectRatioToggleProps) {
  return (
    <div className="flex items-center gap-1 rounded-md border border-border bg-surface p-1">
      {(Object.keys(ASPECT_RATIOS) as AspectRatioKey[]).map((ratio) => (
        <button
          key={ratio}
          onClick={() => onChange(ratio)}
          className={cn(
            "rounded-sm border px-3 py-1.5 font-mono text-xs transition-all duration-200",
            current === ratio
              ? "border-accent/30 bg-accent/10 text-accent shadow-sm"
              : "border-transparent text-secondary hover:bg-surface-highlight hover:text-primary",
          )}
        >
          {ratio}
        </button>
      ))}
    </div>
  );
}
