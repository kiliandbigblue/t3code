import { describe, expect, it } from "vite-plus/test";

import { pullsReviewTarget } from "./pullsReview.logic";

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
