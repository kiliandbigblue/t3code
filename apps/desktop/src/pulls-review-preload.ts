import type { DesktopPullsReviewConfig } from "@t3tools/contracts";
import { ipcRenderer } from "electron";

import {
  ADD_TO_AGENT_CHANNEL,
  CONFIG_CHANNEL,
  installAddToAgent,
} from "./pullsReview/PullsReviewGuest.ts";

const configure = installAddToAgent(document, (comment) =>
  ipcRenderer.sendToHost(ADD_TO_AGENT_CHANNEL, comment),
);
ipcRenderer.on(CONFIG_CHANNEL, (_event, config: DesktopPullsReviewConfig) => configure(config));
