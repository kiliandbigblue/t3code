import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

/** The part of a WebContents that drives its main frame. */
export interface ElectronPage {
  readonly id: number;
  readonly getURL: () => string;
  readonly loadURL: (url: string) => Promise<void>;
  readonly reload: () => void;
  readonly isDestroyed: () => boolean;
}

export class ElectronWebContents extends Context.Service<
  ElectronWebContents,
  {
    /** Live pages in one session partition, oldest first. */
    readonly listInPartition: (partition: string) => Effect.Effect<ReadonlyArray<ElectronPage>>;
  }
>()("@t3tools/desktop/electron/ElectronWebContents") {}

/** @public */
export const make = ElectronWebContents.of({
  listInPartition: Effect.fn("ElectronWebContents.listInPartition")(function* (partition) {
    return yield* Effect.sync(() => {
      const session = Electron.session.fromPartition(partition);
      return Electron.webContents
        .getAllWebContents()
        .filter((contents) => !contents.isDestroyed() && contents.session === session)
        .toSorted((a, b) => a.id - b.id);
    });
  }),
});

export const layer = Layer.succeed(ElectronWebContents, make);
