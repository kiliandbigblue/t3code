import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronWebContents from "../electron/ElectronWebContents.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopPullsReview from "./DesktopPullsReview.ts";

// The magic-link row of devframe's auth banner, as pulls.review 0.3.6 prints it to a pipe.
const BANNER_LINK_ROW =
  "\u001b[2m│\u001b[22m \u001b[2mor open   \u001b[22m  \u001b[36mhttp://localhost:7390/#devframe_otp=125354\u001b[39m    \u001b[2m│\u001b[22m";
const SERVING = "pulls.review is serving http://localhost:7390/\n";

const fakeHandle = (all: Stream.Stream<Uint8Array>) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    isRunning: Effect.succeed(true),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
  });

const fakePage = (id: number, url: string, loads: Array<[number, string]>) => ({
  id,
  getURL: () => url,
  loadURL: (next: string) => {
    loads.push([id, next]);
    return Promise.resolve();
  },
  reload: () => undefined,
  isDestroyed: () => false,
});

/** Each `npx` spawn hands the test the queue that is its output; ending the queue ends the process. */
const makeFakeServer = (
  options: {
    readonly npxMissing?: boolean;
    readonly pages?: ReadonlyArray<ElectronWebContents.ElectronPage>;
  } = {},
) =>
  Effect.gen(function* () {
    const spawned = yield* Queue.unbounded<Queue.Queue<string, Cause.Done>>();
    const spawns = yield* Ref.make(0);
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand" || command.command !== "npx") {
          return fakeHandle(Stream.empty);
        }
        if (options.npxMissing) {
          return yield* PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
            pathOrDescriptor: "npx",
          });
        }
        const output = yield* Queue.unbounded<string, Cause.Done>();
        yield* Ref.update(spawns, (count) => count + 1);
        yield* Queue.offer(spawned, output);
        return fakeHandle(Stream.encodeText(Stream.fromQueue(output)));
      }),
    );
    const layer = DesktopPullsReview.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          DesktopEnvironment.layer({
            dirname: "/repo/apps/desktop/src",
            homeDirectory: "/test-home",
            platform: "darwin",
            processArch: "arm64",
            appVersion: "1.2.3",
            appPath: "/repo",
            isPackaged: true,
            resourcesPath: "/missing/resources",
            runningUnderArm64Translation: false,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(Path.layer, DesktopConfig.layerTest({ T3CODE_HOME: "/test-home" })),
            ),
            Layer.orDie,
          ),
          FileSystem.layerNoop({ makeDirectory: () => Effect.void }),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(ElectronWebContents.ElectronWebContents, {
            listInPartition: () => Effect.succeed(options.pages ?? []),
          }),
          Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
            installIntoProcess: Effect.succeed(true),
            awaitDiscovery: Effect.succeed(true),
            awaitUserShellDiscovery: Effect.succeed(true),
            discoveryFinished: Effect.succeed(true),
            updates: Stream.empty,
          }),
        ),
      ),
    );
    return { layer, nextServer: Queue.take(spawned), spawns: Ref.get(spawns) };
  });

const target = { repository: "antfu/pulls.review", number: 12 };

describe("DesktopPullsReview", () => {
  it("reads the code from devframe's auth banner", () => {
    assert.equal(DesktopPullsReview.parseAuthCode(BANNER_LINK_ROW), "125354");
    assert.equal(DesktopPullsReview.parseAuthCode("│ auth code   125354 │"), null);
  });

  it("puts the code in the page's fragment, replacing an older one", () => {
    assert.equal(
      DesktopPullsReview.withAuthCode("http://localhost:7390/gh/antfu/pulls.review/12", "125354"),
      "http://localhost:7390/gh/antfu/pulls.review/12#devframe_otp=125354",
    );
    assert.equal(
      DesktopPullsReview.withAuthCode("http://localhost:7390/gh/a/b/1#devframe_otp=1", "2"),
      "http://localhost:7390/gh/a/b/1#devframe_otp=2",
    );
  });

  it.effect("starts one server for concurrent opens and answers once it serves", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeServer();
      yield* Effect.gen(function* () {
        const pullsReview = yield* DesktopPullsReview.DesktopPullsReview;
        const first = yield* pullsReview.open(target).pipe(Effect.forkChild);
        const second = yield* pullsReview.open(target).pipe(Effect.forkChild);
        const output = yield* fake.nextServer;
        yield* Queue.offer(output, SERVING);

        const expected = {
          ok: true,
          url: "http://localhost:7390/gh/antfu/pulls.review/12",
          preloadUrl: "file:///repo/apps/desktop/src/pulls-review-preload.cjs",
        } as const;
        assert.deepEqual(yield* Fiber.join(first), expected);
        assert.deepEqual(yield* Fiber.join(second), expected);
        assert.deepEqual(yield* pullsReview.open(target), expected);
        assert.equal(yield* fake.spawns, 1);
      }).pipe(Effect.provide(fake.layer));
    }),
  );

  it.effect("says why a server did not start, then starts anew", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeServer();
      yield* Effect.gen(function* () {
        const pullsReview = yield* DesktopPullsReview.DesktopPullsReview;
        for (const [lines, expected] of [
          [
            ["\u001b[31mlisten EADDRINUSE 127.0.0.1:7390\u001b[39m\n"],
            { reason: "port-in-use", details: "listen EADDRINUSE 127.0.0.1:7390" },
          ],
          [
            ["pulls.review is serving http://localhost:7391/\n"],
            {
              reason: "unexpected-origin",
              details:
                "pulls.review is serving http://localhost:7391/\n" +
                "Expected http://localhost:7390, got http://localhost:7391.",
            },
          ],
          [["pulls.review is ready at http://localhost:7390/\n"], { reason: "not-ready" }],
        ] as const) {
          const failed = yield* pullsReview.open(target).pipe(Effect.forkChild);
          const output = yield* fake.nextServer;
          for (const line of lines) yield* Queue.offer(output, line);
          yield* Queue.end(output);
          const result = yield* Fiber.join(failed);
          assert.isFalse(result.ok);
          if (result.ok) return;
          assert.equal(result.reason, expected.reason);
          if ("details" in expected) assert.equal(result.details, expected.details);
        }

        const retried = yield* pullsReview.open(target).pipe(Effect.forkChild);
        yield* Queue.offer(yield* fake.nextServer, SERVING);
        assert.isTrue((yield* Fiber.join(retried)).ok);
        assert.equal(yield* fake.spawns, 4);
      }).pipe(Effect.provide(fake.layer));
    }),
  );

  it.effect("tells the user to install Node.js when npx is missing", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeServer({ npxMissing: true });
      const result = yield* Effect.gen(function* () {
        return yield* (yield* DesktopPullsReview.DesktopPullsReview).open(target);
      }).pipe(Effect.provide(fake.layer));
      assert.deepInclude(result, { ok: false, reason: "node-missing" });
    }),
  );

  it.effect("fails every waiting open together when the server misses its deadline", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeServer();
      yield* Effect.gen(function* () {
        const pullsReview = yield* DesktopPullsReview.DesktopPullsReview;
        const first = yield* pullsReview.open(target).pipe(Effect.forkChild);
        const output = yield* fake.nextServer;
        yield* Queue.offer(output, "Downloading pulls.review…\n");
        yield* TestClock.adjust(Duration.minutes(2));
        const second = yield* pullsReview.open(target).pipe(Effect.forkChild);
        yield* TestClock.adjust(Duration.minutes(1));

        const expected = {
          ok: false,
          reason: "not-ready",
          details: "Downloading pulls.review…",
        } as const;
        assert.deepEqual(yield* Fiber.join(first), expected);
        assert.deepEqual(yield* Fiber.join(second), expected);
        assert.equal(yield* fake.spawns, 1);
      }).pipe(Effect.provide(fake.layer));
    }),
  );

  it.effect("redeems each code in one tab, the newest that has not had one", () =>
    Effect.gen(function* () {
      const loads: Array<[number, string]> = [];
      const fake = yield* makeFakeServer({
        pages: [
          fakePage(1, "http://localhost:7390/gh/a/b/1", loads),
          fakePage(2, "http://localhost:7390/gh/a/b/2", loads),
          fakePage(3, "https://github.com/a/b/pull/3", loads),
        ],
      });
      yield* Effect.gen(function* () {
        const pullsReview = yield* DesktopPullsReview.DesktopPullsReview;
        const opened = yield* pullsReview.open(target).pipe(Effect.forkChild);
        const output = yield* fake.nextServer;
        for (const code of ["11", "22", "33"]) {
          yield* Queue.offer(output, `http://localhost:7390/#devframe_otp=${code}\n`);
        }
        // Lines are handled in order, so the open answers after all three codes.
        yield* Queue.offer(output, SERVING);
        assert.isTrue((yield* Fiber.join(opened)).ok);
      }).pipe(Effect.provide(fake.layer));

      assert.deepEqual(loads, [
        [2, "http://localhost:7390/gh/a/b/2#devframe_otp=11"],
        [1, "http://localhost:7390/gh/a/b/1#devframe_otp=22"],
        [2, "http://localhost:7390/gh/a/b/2#devframe_otp=33"],
      ]);
    }),
  );
});
