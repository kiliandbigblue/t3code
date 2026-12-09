import {
  DesktopPullsReviewOpenResultSchema,
  DesktopPullsReviewTargetSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DesktopPullsReview from "../../app/DesktopPullsReview.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const openPullsReview = makeIpcMethod({
  channel: IpcChannels.PULLS_REVIEW_OPEN_CHANNEL,
  payload: DesktopPullsReviewTargetSchema,
  result: DesktopPullsReviewOpenResultSchema,
  handler: Effect.fn("desktop.ipc.pullsReview.open")(function* (target) {
    return yield* (yield* DesktopPullsReview.DesktopPullsReview).open(target);
  }),
});
