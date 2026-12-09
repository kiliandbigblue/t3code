import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { DesktopPullsReviewTarget } from "@t3tools/contracts";

/** pulls.review reads pull requests through github.com's API only, not GitHub Enterprise. */
export function pullsReviewTarget(pullRequestUrl: string): DesktopPullsReviewTarget | null {
  const link = sourceControlClients.parseChangeRequestUrl(pullRequestUrl)?.link;
  return link?.host === "github.com" ? { repository: link.repository, number: link.number } : null;
}
