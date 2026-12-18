// Following a vault's changes as the server pushes them, through dropped
// connections: each time the connection is lost or cannot be made, it is
// made again from the cursor after the last change handed on, so the
// changes made meanwhile come first and none is missed (斷線後用 cursor 補齊).
import type { Unsubscribe } from "./capabilities.ts";
import type {
  Changes,
  Cursor,
  CursorExpired,
  Forbidden,
  IncompatibleApiVersion,
  ServerVault,
  Unauthenticated,
} from "./protocol.ts";

export type FollowOptions = {
  /**
   * Waits before connecting again; `attempt` counts the tries since the
   * last connection that worked, from 0, to wait longer each time.
   */
  readonly wait: (attempt: number) => Promise<void>;
  /**
   * The server refused in a way trying again would not change: it no
   * longer accepts the sign-in, no longer gives access to the vault, speaks
   * another protocol version, or no longer knows the cursor (list the vault
   * again and follow from there). Following has stopped.
   */
  readonly failed?: (
    error: CursorExpired | Unauthenticated | Forbidden | IncompatibleApiVersion,
  ) => void;
};

/**
 * Hands each batch of the vault's changes after `cursor` to `onChanges`, as
 * the server pushes them, until the returned function is called.
 */
export const followChanges = (
  server: ServerVault,
  cursor: Cursor,
  onChanges: (changes: Changes) => void,
  options: FollowOptions,
): Unsubscribe => {
  let last = cursor;
  let stopped = false;
  let current: Unsubscribe | undefined;
  let attempt = 0;

  const again = async (): Promise<void> => {
    const tries = attempt;
    attempt += 1;
    await options.wait(tries);
    await connect();
  };

  const connect = async (): Promise<void> => {
    if (stopped) return;
    const subscribed = await server.subscribe(last, {
      changes: (changes) => {
        if (stopped) return;
        last = changes.cursor;
        onChanges(changes);
      },
      lost: () => {
        current = undefined;
        void again();
      },
    });
    if (subscribed._tag === "Ok") {
      attempt = 0;
      if (stopped) subscribed.value();
      else current = subscribed.value;
      return;
    }
    const error = subscribed.error;
    if (error._tag === "ServerUnreachable" || error._tag === "ServerFailed") return again();
    stopped = true;
    options.failed?.(error);
  };

  void connect();
  return () => {
    stopped = true;
    current?.();
    current = undefined;
  };
};
