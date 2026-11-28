// Same-origin messages between INQUEST's Console and the partner marketplace, so the marketplace
// badge changes the moment the issuer publishes (instant inside the Demo view's two iframes).
// Pages also poll as a fallback, so nothing depends on this channel.
export interface PublishedMessage {
  type: "published";
  assetId: string;
}

const NAME = "inquest";

export function announcePublished(assetId: string): void {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = new BroadcastChannel(NAME);
  ch.postMessage({ type: "published", assetId } satisfies PublishedMessage);
  ch.close();
}

/** Subscribe to publishes; returns the unsubscribe function. */
export function onPublished(fn: (assetId: string) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const ch = new BroadcastChannel(NAME);
  ch.onmessage = (e: MessageEvent<PublishedMessage>) => {
    if (e.data?.type === "published") fn(e.data.assetId);
  };
  return () => ch.close();
}
