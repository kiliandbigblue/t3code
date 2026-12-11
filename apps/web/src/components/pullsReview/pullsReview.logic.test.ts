import { describe, expect, it } from "vite-plus/test";

import { pullsReviewAgentComment, pullsReviewTarget } from "./pullsReview.logic";

describe("pullsReviewTarget", () => {
  it.each([
    [
      "https://github.com/antfu/pulls.review/pull/12",
      { repository: "antfu/pulls.review", number: 12 },
    ],
    [
      "https://github.com/antfu/pulls.review/pull/12/files#diff-1",
      { repository: "antfu/pulls.review", number: 12 },
    ],
    ["https://ghe.acme.com/acme/app/pull/3", null],
    ["https://gitlab.com/acme/app/-/merge_requests/2", null],
  ])("%s", (url, expected) => {
    expect(pullsReviewTarget(url)).toEqual(expected);
  });
});

describe("pullsReviewAgentComment", () => {
  const target = { repository: "acme/app", number: 7 };

  it("carries the read lines as a diff chip with the comment", () => {
    expect(
      pullsReviewAgentComment(
        target,
        {
          path: "go.mod",
          side: "additions",
          line: 9,
          lines: [
            { change: "context", oldLineNumber: 8, newLineNumber: 8, content: "\tconnect v1.21.1" },
            { change: "add", oldLineNumber: null, newLineNumber: 9, content: "\tvalidate v0.9.0" },
          ],
          body: "why validate?",
        },
        "1",
      ),
    ).toMatchObject({
      id: "pulls-review:https://github.com/acme/app/pull/7:1",
      sectionTitle: "PR #7 review (https://github.com/acme/app/pull/7)",
      filePath: "go.mod",
      rangeLabel: "8 to 9",
      text: "why validate?",
      diff: "@@ -8,1 +8,2 @@\n \tconnect v1.21.1\n+\tvalidate v0.9.0",
      fenceLanguage: "diff",
    });
  });

  it.each([
    ["additions", "+9"],
    ["deletions", "-9"],
  ] as const)("names the %s line when the guest could not read the code", (side, rangeLabel) => {
    expect(
      pullsReviewAgentComment(
        target,
        { path: "go.mod", side, line: 9, lines: [], body: "why?" },
        "1",
      ),
    ).toMatchObject({ rangeLabel, diff: "", startIndex: 0, endIndex: 0, text: "why?" });
  });
});
