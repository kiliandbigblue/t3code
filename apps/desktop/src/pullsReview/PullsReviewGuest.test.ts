import { expect, it, vi } from "vite-plus/test";

import { installAddToAgent } from "./PullsReviewGuest.ts";

// The shape pulls.review 0.3.6 renders for a file with a new comment box on `slot`. Pierre marks a
// split selection in both columns unless told a side.
const renderPullsReviewFile = (slot: string) => {
  document.body.innerHTML = `
    <div class="sticky"><header>
      <div><span class="text-sm font-mono"><span aria-hidden="true"></span><span><span>src/</span><span>app.go</span></span></span></div>
    </header></div>
    <div class="overflow-hidden">
      <div id="diff">
        <div slot="${slot}" data-annotation-slot>
          <div class="my-1"><div class="flex flex-col gap-2 p-2">
            <textarea></textarea>
            <div class="flex justify-end gap-2">
              <button class="text">Cancel</button>
              <button class="secondary" disabled>Add single comment</button>
              <button class="primary">Start a review</button>
            </div>
          </div></div>
        </div>
      </div>
    </div>`;
  document.querySelector("#diff")!.attachShadow({ mode: "open" }).innerHTML = `
    <pre>
      <code data-deletions><div data-line="16" data-alt-line="17" data-line-type="context" data-selected-line="single">)</div></code>
      <code data-additions>
        <div data-column-number="17" data-line-type="context" data-selected-line="first">17</div>
        <div data-line="17" data-alt-line="16" data-line-type="context" data-selected-line="first">)
</div>
        <div data-line="18" data-line-type="change-addition" data-selected-line="last">	b v1.2.0
</div>
      </code>
    </pre>`;
};

it("sends the comment with its file, lines and code, then closes the box", () => {
  renderPullsReviewFile("annotation-additions-18");
  const send = vi.fn();
  installAddToAgent(document, send)({ addToAgentLabel: "Add to agent" });
  const button = document.querySelector<HTMLButtonElement>("[data-t3code-add-to-agent]")!;
  const textarea = document.querySelector("textarea")!;
  using cancel = vi.spyOn(document.querySelector<HTMLButtonElement>(".text")!, "click");

  expect(button.nextElementSibling?.textContent).toBe("Start a review");
  expect(button.className).toBe("secondary");
  expect(button.disabled).toBe(false);

  button.click();
  expect(send).not.toHaveBeenCalled();

  textarea.value = "  why a new dependency?  ";
  button.click();

  expect(send).toHaveBeenCalledWith({
    path: "src/app.go",
    side: "additions",
    line: 18,
    lines: [
      { change: "context", oldLineNumber: 16, newLineNumber: 17, content: ")" },
      { change: "add", oldLineNumber: null, newLineNumber: 18, content: "\tb v1.2.0" },
    ],
    body: "why a new dependency?",
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it("numbers a context line on the deletions side by its old line", () => {
  renderPullsReviewFile("annotation-deletions-16");
  const send = vi.fn();
  installAddToAgent(document, send)({ addToAgentLabel: "Add to agent" });
  document.querySelector("textarea")!.value = "why?";
  document.querySelector<HTMLButtonElement>("[data-t3code-add-to-agent]")!.click();

  expect(send).toHaveBeenCalledWith({
    path: "src/app.go",
    side: "deletions",
    line: 16,
    lines: [{ change: "context", oldLineNumber: 16, newLineNumber: 17, content: ")" }],
    body: "why?",
  });
});
