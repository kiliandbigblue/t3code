import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  DESKTOP_PULLS_REVIEW_PARTITION,
  type DesktopPullsReviewFailure,
  type DesktopPullsReviewOpenResult,
  type DesktopPullsReviewTarget,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { T } from "gt-react";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";

type PanelFailure = Pick<DesktopPullsReviewFailure, "details"> & {
  reason: DesktopPullsReviewFailure["reason"] | "desktop-only";
};

const openPullsReview = (
  target: DesktopPullsReviewTarget,
): Promise<DesktopPullsReviewOpenResult | ({ ok: false } & PanelFailure)> =>
  window.desktopBridge?.pullsReview
    .open(target)
    .catch(
      (error: unknown) => ({ ok: false, reason: "failed", details: String(error) }) as const,
    ) ?? Promise.resolve({ ok: false, reason: "desktop-only", details: "" });

// Keyed by value (Effect's structural equality). Not kept alive: a tab mounting again asks again,
// which restarts a server that has died.
const pullsReviewPageAtom = Atom.family((target: DesktopPullsReviewTarget) =>
  Atom.make(Effect.promise(() => openPullsReview(target))).pipe(
    Atom.withLabel(`pulls-review:${target.repository}#${target.number}`),
  ),
);

function FailureMessage({ reason }: { reason: PanelFailure["reason"] }) {
  switch (reason) {
    case "desktop-only":
      return <T>pulls.review needs the T3 Code desktop app.</T>;
    case "node-missing":
      return <T>pulls.review runs with Node.js. Install Node.js from nodejs.org, then retry.</T>;
    case "port-in-use":
      return (
        <T>
          Port 7390 is already in use, probably by a pulls.review that is still running. Stop the
          process using port 7390, then retry.
        </T>
      );
    case "unexpected-origin":
      return (
        <T>
          pulls.review started on an address other than http://localhost:7390, so it can’t open.
        </T>
      );
    case "not-ready":
      return (
        <T>
          pulls.review didn’t report that it was ready. A new version of pulls.review may have
          changed what it prints.
        </T>
      );
    case "failed":
      return <T>Something went wrong while starting pulls.review.</T>;
  }
}

function PullsReviewFailureState({
  failure,
  onRetry,
}: {
  failure: PanelFailure;
  onRetry: () => void;
}) {
  return (
    <Empty className="min-h-0 overflow-y-auto">
      <EmptyHeader>
        <EmptyTitle>
          <T>pulls.review could not start</T>
        </EmptyTitle>
        <EmptyDescription>
          <FailureMessage reason={failure.reason} />
        </EmptyDescription>
      </EmptyHeader>
      {failure.details ? (
        <details className="w-full text-left text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            <T>Details</T>
          </summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono whitespace-pre-wrap">
            {failure.details}
          </pre>
        </details>
      ) : null}
      {failure.reason === "desktop-only" ? null : (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshIcon size="sm" refreshing={false} />
          <T>Retry</T>
        </Button>
      )}
    </Empty>
  );
}

export function PullsReviewPanel({ target }: { target: DesktopPullsReviewTarget }) {
  const atom = pullsReviewPageAtom({ repository: target.repository, number: target.number });
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);

  if (result.waiting || result._tag === "Initial") {
    return (
      <Empty>
        <Spinner size="lg" tone="muted" />
        <EmptyHeader>
          <EmptyTitle>
            <T>Starting pulls.review…</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The first start downloads it, which can take a minute.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  if (result._tag === "Failure") {
    return <PullsReviewFailureState failure={{ reason: "failed", details: "" }} onRetry={retry} />;
  }
  if (!result.value.ok) {
    return <PullsReviewFailureState failure={result.value} onRetry={retry} />;
  }
  return (
    <webview
      src={result.value.url}
      partition={DESKTOP_PULLS_REVIEW_PARTITION}
      // Electron needs allowpopups at attachment. React drops boolean values for unknown attributes.
      {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
      className="flex min-h-0 w-full flex-1"
    />
  );
}
