import type { DesktopPullsReviewAgentComment, DesktopPullsReviewConfig } from "@t3tools/contracts";

// Mirror DESKTOP_PULLS_REVIEW_*_CHANNEL in packages/contracts/src/ipc.ts: a sandboxed preload
// bundles everything it imports, and contracts would pull in all of effect.
export const CONFIG_CHANNEL = "pulls-review:config";
export const ADD_TO_AGENT_CHANNEL = "pulls-review:add-to-agent";

type DiffLine = DesktopPullsReviewAgentComment["lines"][number];

// pulls.review's own markup, which @latest may change. A miss leaves its comment box as it was.
const SLOT_NAME = /^annotation-(additions|deletions)-(\d+)$/;
const MARKER = "data-t3code-add-to-agent";
// A new comment's box; a thread's reply box sits in a <footer> and is left alone.
const COMPOSER = "[data-annotation-slot] > div > div.flex-col";

function toDiffLine(row: Element): DiffLine | null {
  const line = Number(row.getAttribute("data-line"));
  const altLine = Number(row.getAttribute("data-alt-line"));
  if (!Number.isInteger(line) || line <= 0) return null;
  const content = (row.textContent ?? "").replace(/\n$/, "");
  const type = row.getAttribute("data-line-type");
  if (type === "change-addition") {
    return { change: "add", oldLineNumber: null, newLineNumber: line, content };
  }
  if (type === "change-deletion") {
    return { change: "delete", oldLineNumber: line, newLineNumber: null, content };
  }
  const alt = Number.isInteger(altLine) && altLine > 0 ? altLine : null;
  // A context row is numbered by its own column: old lines on the deletions side of a split view.
  return row.closest("[data-deletions]") !== null
    ? { change: "context", oldLineNumber: line, newLineNumber: alt, content }
    : { change: "context", oldLineNumber: alt, newLineNumber: line, content };
}

/** The diff rows the comment covers: pierre's selection when it holds the anchor, else the anchor. */
function readLines(
  diff: ShadowRoot | null,
  side: "additions" | "deletions",
  line: number,
): DiffLine[] {
  if (diff === null) return [];
  const rows = Array.from(
    diff.querySelectorAll(`[data-line="${line}"][data-line-type]:not([data-column-number])`),
  );
  const anchor = rows.find((row) =>
    side === "deletions"
      ? row.getAttribute("data-line-type") === "change-deletion" ||
        row.closest("[data-deletions]") !== null
      : row.getAttribute("data-line-type") !== "change-deletion" &&
        row.closest("[data-deletions]") === null,
  );
  if (anchor === undefined) return [];
  // Pierre marks a split row in both columns unless told a side; read only the anchor's column.
  const column = anchor.closest("code") ?? diff;
  const selected = Array.from(
    column.querySelectorAll("[data-selected-line][data-line-type]:not([data-column-number])"),
  );
  const covered = selected.includes(anchor) ? selected : [anchor];
  return covered.flatMap((row) => toDiffLine(row) ?? []);
}

/** What "Add to agent" sends for the comment box around `textarea`, or null if it is not one. */
function readAgentComment(textarea: HTMLTextAreaElement): DesktopPullsReviewAgentComment | null {
  const slot = textarea.closest("[data-annotation-slot]");
  const match = SLOT_NAME.exec(slot?.getAttribute("slot") ?? "");
  // The slot's parent hosts pierre's shadow root; the file header sits just before that block.
  const diffHost = slot?.parentElement;
  const header = diffHost?.parentElement?.previousElementSibling?.querySelector("header");
  const path = header?.querySelector(".font-mono")?.textContent?.trim();
  if (!match || !diffHost || !path) return null;
  const side = match[1] === "deletions" ? "deletions" : "additions";
  const line = Number(match[2]);
  return {
    path,
    side,
    line,
    lines: readLines(diffHost.shadowRoot, side, line),
    body: textarea.value.trim(),
  };
}

/**
 * Adds an "Add to agent" button beside each pulls.review line comment box. It sends the comment
 * to the host and closes the box, which is how its own Cancel button leaves it.
 */
export function installAddToAgent(
  root: Document,
  send: (comment: DesktopPullsReviewAgentComment) => void,
): (config: DesktopPullsReviewConfig) => void {
  let label: string | null = null;

  const decorate = (textarea: HTMLTextAreaElement) => {
    const box = textarea.closest(COMPOSER);
    const buttons = Array.from(
      box?.querySelectorAll<HTMLButtonElement>(":scope > div > button") ?? [],
    );
    const row = buttons[0]?.parentElement;
    const cancel = buttons[0];
    const primary = buttons.at(-1);
    if (label === null || !row || !cancel || !primary || buttons.length < 2) return;
    if (row.querySelector(`[${MARKER}]`) !== null || readAgentComment(textarea) === null) return;
    // Borrow the secondary button's look; with a pending review only Cancel and the primary exist.
    const template = buttons.length > 2 ? buttons[buttons.length - 2]! : cancel;
    const button = template.cloneNode(false) as HTMLButtonElement;
    button.setAttribute(MARKER, "");
    button.type = "button";
    button.textContent = label;
    // The template may be disabled while the box is empty; the click handler checks that itself.
    button.disabled = false;
    button.addEventListener("click", () => {
      const comment = readAgentComment(textarea);
      if (comment === null || comment.body.length === 0) return;
      send(comment);
      cancel.click();
    });
    row.insertBefore(button, primary);
  };

  let scheduled = false;
  const scan = () => {
    scheduled = false;
    for (const textarea of root.querySelectorAll<HTMLTextAreaElement>(`${COMPOSER} textarea`)) {
      decorate(textarea);
    }
  };
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(scan);
  }).observe(root, { childList: true, subtree: true });

  return (config) => {
    label = config.addToAgentLabel;
    scan();
  };
}
