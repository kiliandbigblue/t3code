import * as NodeURL from "node:url";

import {
  DESKTOP_PULLS_REVIEW_PARTITION,
  DesktopPullsReviewFailureReasonSchema,
  type DesktopPullsReviewFailure,
  type DesktopPullsReviewFailureReason,
  type DesktopPullsReviewOpenResult,
  type DesktopPullsReviewTarget,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ElectronWebContents from "../electron/ElectronWebContents.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo } = makeComponentLogger("desktop-pulls-review");

// One fixed origin: pulls.review keeps its settings (agent, model, theme) in that origin's
// localStorage, so another port would silently start the user over.
const PORT = 7390;
const ORIGIN = `http://localhost:${PORT}`;
const NPX_ARGS = ["-y", "pulls.review@latest", "--no-open", "--port", String(PORT)];
const START_TIMEOUT = Duration.minutes(3);
const OUTPUT_TAIL_LINES = 20;

// pulls.review's console output is the whole integration, and @latest may change it. A change
// surfaces as "not-ready" with the output attached rather than as a hang.
const stripAnsi = (line: string): string => line.replace(/\u001b\[[0-9;]*m/g, "");

/** The origin in pulls.review's "is serving" line. */
const parseServingOrigin = (line: string): string | null => {
  const url = /^pulls\.review is serving (\S+)/.exec(line)?.[1];
  if (url === undefined) return null;
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** The one-time code in the magic link devframe prints whenever an untrusted tab asks for one. */
export const parseAuthCode = (line: string): string | null =>
  /[#&]devframe_otp=(\d+)/.exec(line)?.[1] ?? null;

const exitedReason = (output: string): DesktopPullsReviewFailureReason =>
  output.includes("EADDRINUSE")
    ? "port-in-use"
    : // cmd.exe's answer when npx is not on PATH.
      output.includes("is not recognized as an internal or external command")
      ? "node-missing"
      : "not-ready";

/** The devframe client redeems a code from its page's fragment when the page loads. */
export const withAuthCode = (pageUrl: string, code: string): string => {
  const url = new URL(pageUrl);
  const fragment = new URLSearchParams(url.hash.slice(1));
  fragment.set("devframe_otp", code);
  url.hash = fragment.toString();
  return url.href;
};

const pullsReviewPageUrl = ({ repository, number }: DesktopPullsReviewTarget): string =>
  `${ORIGIN}/gh/${repository}/${number}`;

class PullsReviewStartError extends Schema.TaggedError<PullsReviewStartError>()(
  "PullsReviewStartError",
  { reason: DesktopPullsReviewFailureReasonSchema, detail: Schema.String },
) {}

const startError = (reason: DesktopPullsReviewFailureReason, detail = "") =>
  new PullsReviewStartError({ reason, detail });

interface Server {
  readonly ready: Deferred.Deferred<void, DesktopPullsReviewFailure>;
  readonly fiber: Fiber.Fiber<never, PullsReviewStartError>;
}

export class DesktopPullsReview extends Context.Service<
  DesktopPullsReview,
  {
    readonly open: (
      target: DesktopPullsReviewTarget,
    ) => Effect.Effect<DesktopPullsReviewOpenResult>;
    readonly stop: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopPullsReview") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const webContents = yield* ElectronWebContents.ElectronWebContents;
  const layerScope = yield* Effect.scope;
  const server = yield* SynchronizedRef.make<Server | null>(null);
  // pulls.review keys its cache off the git repository it runs in; GitHub pages need no checkout.
  const cwd = environment.path.join(environment.baseDir, "pulls-review");
  const options = { cwd, forceKillAfter: Duration.seconds(3) };
  // cmd.exe needs the whole line as one command. The spawner kills Windows trees with taskkill /T.
  const command =
    environment.platform === "win32"
      ? ChildProcess.make(["npx", ...NPX_ARGS].join(" "), [], { ...options, shell: true })
      : ChildProcess.make("npx", NPX_ARGS, options);

  /** One code per tab: the newest tab this server has not given one, else the newest tab. */
  const redeemAuthCode = Effect.fn("DesktopPullsReview.redeemAuthCode")(function* (
    code: string,
    given: Set<number>,
  ) {
    const pages = (yield* webContents.listInPartition(DESKTOP_PULLS_REVIEW_PARTITION)).filter(
      (page) => page.getURL().startsWith(`${ORIGIN}/`),
    );
    const page = pages.findLast((candidate) => !given.has(candidate.id)) ?? pages.at(-1);
    if (page === undefined) return;
    given.add(page.id);
    // A fragment-only change is a same-document navigation, so the reload is what reruns auth.
    yield* Effect.sync(() => {
      void page
        .loadURL(withAuthCode(page.getURL(), code))
        .catch(() => undefined)
        .then(() => {
          if (!page.isDestroyed()) page.reload();
        });
    });
  });

  /** Runs until the process exits, then fails with why it would not (or no longer) serve. */
  const serve = Effect.fn("DesktopPullsReview.serve")(
    function* (
      ready: Deferred.Deferred<void, DesktopPullsReviewFailure>,
      tail: Ref.Ref<ReadonlyArray<string>>,
    ) {
      yield* shellEnvironment.awaitDiscovery;
      yield* fileSystem.makeDirectory(cwd, { recursive: true });
      yield* spawner.exitCode(ChildProcess.make("git", ["init", "--quiet"], { cwd }));
      const given = new Set<number>();
      yield* spawner.streamLines(command, { includeStderr: true }).pipe(
        Stream.runForEach((raw) =>
          Effect.gen(function* () {
            const line = stripAnsi(raw);
            yield* Ref.update(tail, (lines) => [...lines, line].slice(-OUTPUT_TAIL_LINES));
            const origin = parseServingOrigin(line);
            if (origin !== null && origin !== ORIGIN) {
              return yield* startError("unexpected-origin", `Expected ${ORIGIN}, got ${origin}.`);
            }
            if (origin !== null) yield* Deferred.succeed(ready, undefined);
            const code = parseAuthCode(line);
            if (code !== null) yield* redeemAuthCode(code, given);
          }),
        ),
        Effect.catchTags({
          PlatformError: (error) =>
            Effect.fail(
              startError(
                error.reason._tag === "NotFound" ? "node-missing" : "failed",
                error.message,
              ),
            ),
        }),
      );
      return yield* startError(exitedReason((yield* Ref.get(tail)).join("\n")));
    },
    Effect.catchTags({
      PlatformError: (error) => Effect.fail(startError("failed", error.message)),
    }),
  );

  const deadline = (ready: Deferred.Deferred<void, DesktopPullsReviewFailure>) =>
    Effect.sleep(START_TIMEOUT).pipe(
      Effect.andThen(Deferred.isDone(ready)),
      Effect.flatMap((done) => (done ? Effect.never : Effect.fail(startError("not-ready")))),
    );

  const start = Effect.gen(function* () {
    const ready = yield* Deferred.make<void, DesktopPullsReviewFailure>();
    const tail = yield* Ref.make<ReadonlyArray<string>>([]);
    // Runs on every exit (death, deadline, stop) and is a no-op for `ready` once it served.
    const settle = Effect.fn("DesktopPullsReview.settle")(function* (
      exit: Exit.Exit<never, PullsReviewStartError>,
    ) {
      // Forgotten before its failure is heard, so an open that follows starts a new server.
      yield* SynchronizedRef.update(server, (current) =>
        current?.ready === ready ? null : current,
      );
      const { reason, detail } = Option.getOrElse(Exit.findErrorOption(exit), () =>
        startError("failed"),
      );
      const details = [...(yield* Ref.get(tail)), detail].filter(Boolean).join("\n");
      yield* logInfo("pulls.review stopped", { reason, details });
      yield* Deferred.fail(ready, { ok: false as const, reason, details });
    });
    const fiber = yield* serve(ready, tail).pipe(
      Effect.raceFirst(deadline(ready)),
      Effect.onExit(settle),
      Effect.forkIn(layerScope),
    );
    return { ready, fiber } satisfies Server;
  });

  const stop = Effect.gen(function* () {
    const current = yield* SynchronizedRef.get(server);
    if (current !== null) yield* Fiber.interrupt(current.fiber);
  }).pipe(Effect.withSpan("DesktopPullsReview.stop"));

  const open = Effect.fn("DesktopPullsReview.open")(function* (target: DesktopPullsReviewTarget) {
    const current = yield* SynchronizedRef.modifyEffect(server, (current) =>
      current !== null
        ? Effect.succeed([current, current] as const)
        : start.pipe(Effect.map((next) => [next, next] as const)),
    );
    return yield* Deferred.await(current.ready).pipe(
      Effect.as<DesktopPullsReviewOpenResult>({
        ok: true,
        url: pullsReviewPageUrl(target),
        preloadUrl: NodeURL.pathToFileURL(environment.pullsReviewPreloadPath).href,
      }),
      Effect.catch((failure) => Effect.succeed(failure)),
    );
  });

  return DesktopPullsReview.of({ open, stop });
});

export const layer = Layer.effect(DesktopPullsReview, make);
