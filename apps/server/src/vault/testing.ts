// Live connections for the server's tests: a WebSocket to the Worker
// itself, opened the way workerd lets a test open one, through `fetch`.
import { exports as worker } from "cloudflare:workers";
import type { OpenSocket } from "@kushi/core/sync/http-server-vault.ts";

/** Opens a WebSocket to the Worker under test; `url` is a ws:// or wss:// URL. */
export const workerSockets: OpenSocket = async (url, handlers) => {
  const response = await worker.default.fetch(url.replace(/^ws/, "http"), {
    headers: { Upgrade: "websocket" },
  });
  const socket = response.webSocket;
  if (socket === null) return undefined;
  socket.accept();
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") handlers.message(event.data);
  });
  socket.addEventListener("close", () => handlers.closed());
  return { close: () => socket.close() };
};
