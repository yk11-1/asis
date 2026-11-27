import { gunzipSync } from "node:zlib";
import type { InlineGuideViewerAssets } from "@plannotator/core/guide-format";
import { OFFLINE_VIEWER_GZIP } from "./offline-viewer.generated";

let viewer: InlineGuideViewerAssets | undefined;

export function loadOfflineGuideViewer(): InlineGuideViewerAssets {
  return viewer ??= JSON.parse(gunzipSync(Buffer.from(OFFLINE_VIEWER_GZIP, "base64")).toString("utf8"));
}
