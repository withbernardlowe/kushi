import { panic } from "../lib/result/index.ts";
import type { SizeLimits } from "./limits.ts";
import { createMemoryServerVault, type MemoryServerVault } from "./memory-server.ts";
import { describeProtocolContract } from "./protocol-contract.ts";
import type { ServerVault } from "./protocol.ts";

const opened = new WeakMap<ServerVault, MemoryServerVault>();

/** Small limits, so the contract need not send 100 MB. */
const limits: SizeLimits = { note: 16_384, unhashedUpload: 32_768, attachment: 49_152 };

describeProtocolContract(
  async (seed) => {
    const server = createMemoryServerVault(seed, { limits });
    opened.set(server, server);
    return server;
  },
  {
    anotherDevice: async (server) =>
      (opened.get(server) ?? panic("Not a vault this test opened")).asDevice("another device"),
    limits,
    deviceNames: { opened: "memory", another: "another device" },
    integrationKey: async (server, name) =>
      (opened.get(server) ?? panic("Not a vault this test opened")).asIntegrationKey(name),
  },
);
