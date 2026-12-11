import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { DesktopPullsReviewAgentComment, DesktopPullsReviewTarget } from "@t3tools/contracts";

import { diffReviewCommentFromLines, type ReviewCommentContext } from "../../reviewCommentContext";

/** pulls.review reads pull requests through github.com's API only, not GitHub Enterprise. */
export function pullsReviewTarget(pullRequestUrl: string): DesktopPullsReviewTarget | null {
  const link = sourceControlClients.parseChangeRequestUrl(pullRequestUrl)?.link;
  return link?.host === "github.com" ? { repository: link.repository, number: link.number } : null;
}

/** A pulls.review line comment as the composer's review chip, titled with the pull request's URL. */
export function pullsReviewAgentComment(
  target: DesktopPullsReviewTarget,
  comment: DesktopPullsReviewAgentComment,
  id: string,
): ReviewCommentContext {
  const url = `https://github.com/${target.repository}/pull/${target.number}`;
  const base = {
    id: `pulls-review:${url}:${id}`,
    sectionId: `pull-request:${target.number}`,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- context title sent to the agent
    sectionTitle: `PR #${target.number} review (${url})`,
    filePath: comment.path,
    text: comment.body,
  };
  const indexes = { startIndex: 0, endIndex: Math.max(0, comment.lines.length - 1) };
  if (comment.lines.length > 0) {
    return { ...diffReviewCommentFromLines({ ...base, lines: comment.lines }), ...indexes };
  }
  // The guest could not read the code, so the agent gets the line to look up itself.
  return {
    ...base,
    ...indexes,
    rangeLabel: `${comment.side === "deletions" ? "-" : "+"}${comment.line}`,
    diff: "",
  };
}
