import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const decodeSessionList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      sessions: Schema.Array(Schema.Struct({ session_id: Schema.String, label: Schema.String })),
    }),
  ),
);
const decodeCreatedSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ session_id: Schema.String })),
);

const run = Effect.fn("rexWindow.run")(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" }));
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
      handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      handle.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) return yield* Effect.fail(stderr.trim() || `exit code ${exitCode}`);
  return stdout;
}, Effect.scoped);

// A worktree and its main checkout share one git common dir, so both map to the repository's name.
const projectName = Effect.fn("rexWindow.projectName")(function* (cwd: string) {
  const path = yield* Path.Path;
  const commonDir = yield* run("git", [
    "-C",
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).pipe(
    Effect.map((output) => output.trim()),
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => ""),
  );
  return path.basename(commonDir) === ".git"
    ? path.basename(path.dirname(commonDir))
    : path.basename(cwd);
});

/**
 * Opens a window in the Rex session named after cwd's project, creating the session when
 * missing, then shows it in the Rex app. Rex cannot report which session the app is showing.
 */
export const openRexWindow = Effect.fn("rexWindow.open")(function* (
  rex: string,
  cwd: string,
  program: ReadonlyArray<string>,
) {
  const label = yield* projectName(cwd);
  const command = program.length === 0 ? [] : ["--", ...program];
  const { sessions } = yield* decodeSessionList(yield* run(rex, ["session", "ls", "--json"]));
  const existing = sessions.find((session) => session.label === label);
  if (existing !== undefined) {
    yield* run(rex, ["window", "new", "-s", existing.session_id, "-c", cwd, ...command]);
  }
  const sessionId =
    existing?.session_id ??
    (yield* decodeCreatedSession(yield* run(rex, ["new", label, "-c", cwd, "--json", ...command])))
      .session_id;
  // The window exists either way; an app that cannot switch (none or several connected) is not a failure.
  yield* run(rex, ["do", "session.select", `session_id=${sessionId}`]).pipe(Effect.ignore);
});
