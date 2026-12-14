import { describe, expect, it, vi } from "vitest";
import { ERC5564_ANNOUNCER } from "@xochi/signer";
import { readStealthHistory } from "./stealthHistory.js";

const range = { chainId: 1, fromBlock: 100n, toBlock: 110n };
const log = {
  removed: false,
  address: ERC5564_ANNOUNCER,
  blockNumber: 104n,
  transactionHash: `0x${"11".repeat(32)}`,
  logIndex: 2,
  args: {
    schemeId: 1n,
    stealthAddress: `0x${"22".repeat(20)}`,
    caller: `0x${"33".repeat(20)}`,
    ephemeralPubKey: "0x04",
    metadata: "0x",
  },
};

function client(logs = [log], latest = 200n) {
  return {
    getBlock: vi.fn().mockResolvedValue({ number: latest }),
    getLogs: vi.fn().mockResolvedValue(logs),
  };
}

describe("historical announcement ranges", () => {
  it("reads only finalized scheme 1 logs from the canonical announcer", async () => {
    const rpc = client();
    await expect(readStealthHistory(rpc, range)).resolves.toMatchObject([
      { blockNumber: 104, schemeId: 1, logIndex: 2 },
    ]);
    expect(rpc.getBlock).toHaveBeenCalledWith({ blockTag: "finalized" });
    expect(rpc.getLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        address: ERC5564_ANNOUNCER,
        args: { schemeId: 1n },
        fromBlock: 100n,
        toBlock: 110n,
        strict: true,
      }),
    );
  });

  it("refuses oversized or unfinalized ranges before fetching logs", async () => {
    const rpc = client([], 105n);
    await expect(readStealthHistory(rpc, { ...range, toBlock: 2100n })).rejects.toThrow("2,000");
    await expect(readStealthHistory(rpc, range)).rejects.toThrow("finalized");
    expect(rpc.getLogs).not.toHaveBeenCalled();
  });

  it("refuses wrong emitters and saturated ranges", async () => {
    await expect(
      readStealthHistory(client([{ ...log, address: log.args.stealthAddress }]), range),
    ).rejects.toThrow("invalid Stealth announcement");
    await expect(readStealthHistory(client(Array(1000).fill(log)), range)).rejects.toThrow(
      "smaller range",
    );
  });
});
