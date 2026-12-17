import { createMemoryServerVault } from "./memory-server.ts";
import { describeProtocolContract } from "./protocol-contract.ts";

describeProtocolContract(async (seed) => createMemoryServerVault(seed));
