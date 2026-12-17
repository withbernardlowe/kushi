import { panic } from "../lib/result/index.ts";
import { createMemoryServerVault, type MemoryServerVault } from "./memory-server.ts";
import { describeProtocolContract } from "./protocol-contract.ts";
import type { ServerVault } from "./protocol.ts";

const opened = new WeakMap<ServerVault, MemoryServerVault>();

describeProtocolContract(
  async (seed) => {
    const server = createMemoryServerVault(seed);
    opened.set(server, server);
    return server;
  },
  {
    anotherDevice: async (server) =>
      (opened.get(server) ?? panic("Not a vault this test opened")).asDevice("another device"),
  },
);
