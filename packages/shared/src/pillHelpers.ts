import { computeLineDiff } from "./guardrails.js";

export interface RectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
}

export interface PillClampInput {
  anchorRect: RectLike;
  editRect: RectLike;
  pillW: number;
  pillH: number;
  viewportW: number;
  viewportH: number;
  gap?: number;
  edgePad?: number;
  topSafe?: number;
}

export interface PillClampResult {
  top: number;
  left: number;
  popoverDir: "up" | "down";
}

function rectsOverlap(a: RectLike, b: RectLike): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function clampPillPosition(input: PillClampInput): PillClampResult {
  const {
    anchorRect,
    editRect,
    pillW,
    pillH,
    viewportW,
    viewportH,
    gap = 8,
    edgePad = 8,
    topSafe = 56
  } = input;

  const maxLeft = Math.max(edgePad, viewportW - pillW - edgePad);
  const maxTop = Math.max(topSafe, viewportH - pillH - edgePad);

  let left = Math.min(maxLeft, Math.max(edgePad, anchorRect.right - pillW));
  let top = anchorRect.top - pillH - gap;

  const boxAt = (t: number, l: number): RectLike => ({
    top: t,
    left: l,
    right: l + pillW,
    bottom: t + pillH
  });

  if (top < topSafe || rectsOverlap(boxAt(top, left), editRect)) {
    const belowTop = anchorRect.bottom + gap;
    if (belowTop + pillH <= viewportH - edgePad && !rectsOverlap(boxAt(belowTop, left), editRect)) {
      top = belowTop;
    } else {
      const rightSideLeft = anchorRect.right + gap;
      const leftSideLeft = anchorRect.left - pillW - gap;
      if (rightSideLeft + pillW <= viewportW - edgePad) {
        left = rightSideLeft;
        top = Math.min(maxTop, Math.max(topSafe, anchorRect.top));
      } else if (leftSideLeft >= edgePad) {
        left = leftSideLeft;
        top = Math.min(maxTop, Math.max(topSafe, anchorRect.top));
      } else {
        top = Math.min(maxTop, Math.max(topSafe, anchorRect.top - pillH - gap));
      }
    }
  }

  const spaceAbove = top - topSafe;
  const spaceBelow = viewportH - edgePad - (top + pillH);
  const popoverDir: "up" | "down" = spaceAbove >= 165 || spaceAbove >= spaceBelow ? "up" : "down";

  return {
    top: Math.round(Math.min(maxTop, Math.max(topSafe, top))),
    left: Math.round(Math.min(maxLeft, Math.max(edgePad, left))),
    popoverDir
  };
}

export interface TextSnapshot {
  previousText: string;
  start: number;
  end: number;
}

export interface SelectionReplaceResult {
  nextText: string;
  replacedSelection: boolean;
  snapshot: TextSnapshot;
}

export function applySelectionReplacement(
  fullText: string,
  start: number,
  end: number,
  replacement: string
): SelectionReplaceResult {
  const safeStart = Math.max(0, Math.min(fullText.length, start));
  const safeEnd = Math.max(safeStart, Math.min(fullText.length, end));
  const replacedSelection = safeEnd > safeStart;

  const nextText = replacedSelection
    ? fullText.slice(0, safeStart) + replacement + fullText.slice(safeEnd)
    : replacement;

  return {
    nextText,
    replacedSelection,
    snapshot: {
      previousText: fullText,
      start: safeStart,
      end: safeEnd
    }
  };
}

export function revertSnapshot(snapshot: TextSnapshot): {
  text: string;
  start: number;
  end: number;
} {
  return {
    text: snapshot.previousText,
    start: snapshot.start,
    end: snapshot.end
  };
}

export interface DiffSummary {
  added: number;
  removed: number;
  preview: string[];
}

export function summarizeLineDiff(before: string, after: string): DiffSummary {
  const lines = computeLineDiff(before, after);
  let added = 0;
  let removed = 0;
  const preview: string[] = [];

  for (const entry of lines) {
    if (entry.type === "add") {
      added += 1;
      if (preview.length < 4 && entry.line.trim()) {
        preview.push(`+ ${entry.line.trim().slice(0, 72)}`);
      }
    } else if (entry.type === "remove") {
      removed += 1;
      if (preview.length < 4 && entry.line.trim()) {
        preview.push(`- ${entry.line.trim().slice(0, 72)}`);
      }
    }
  }

  return { added, removed, preview };
}
