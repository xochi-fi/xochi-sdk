import {
  appendAttributionToCalldata,
  getContracts,
  getSpreadOracleConfig,
  getGatingServiceAddress,
  normalizeReferralCode,
  resolveFiatCurrencyBytes32,
} from "@zkp2p/sdk";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodePacked,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  zeroAddress,
  zeroHash,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";
import { PEER_ENVIRONMENT, PEER_REFERRAL_CODE } from "../../config.js";
import { ambirePaymaster, feeCollector, minedBlock, walletOperation } from "./approvalRecovery.js";
import type { MakerChainReceipt, MakerChainTransaction, MakerPublicClient } from "./liveReads.js";
import type { DepositAttempt, MakerPreparedTransaction } from "./offramp.js";
import type { PeerDiscoveryOptions } from "./types.js";
import { peerConfiguration } from "./discovery.js";
import { followingRate } from "./marketRate.js";
import { paysOut, SMALLEST_PURCHASE } from "./payouts.js";

const walletAbi = parseAbi(["function executeBySender((address,uint256,bytes)[])"]);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const listing = z.object({
  paymentMethodData: z.tuple([z.object({ payeeDetails: z.string().regex(/^0x[0-9a-f]{64}$/i) })]),
  currencies: z.tuple([z.tuple([z.object({ minConversionRate: z.bigint().positive() })])]),
});

// A live handoff has the plan and private payee hash. On reload only the
// protected transaction hash and public summary survive. Reconstruct the
// exact SDK call from that transaction, never a new wallet plan.
export async function wrappedCreation(
  client: MakerPublicClient,
  hash: string,
  tx: MakerChainTransaction,
  receipt: MakerChainReceipt,
  owner: Address,
  attempt: DepositAttempt,
  now: number,
  environment: PeerDiscoveryOptions["environment"] = PEER_ENVIRONMENT,
  expected?: MakerPreparedTransaction,
) {
  const config = peerConfiguration({ environment });
  const contracts = getContracts(8453, environment),
    abi = contracts.abis.escrowV2!;
  const escrow = config.escrow as Address,
    token = config.settlement.asset_id as Address;
  const { rail, currency } = attempt,
    amount = BigInt(attempt.amount);
  if (!paysOut(config.rails, rail, currency) || amount <= 0n) return;
  const block = await minedBlock(client, hash, tx, receipt, attempt, now);
  if (!block?.hash || !same(block.transactions?.[tx.transactionIndex!] ?? "", hash)) return;
  const operation = walletOperation(hash, tx, receipt, owner);
  if (!operation || !same(operation.userOperation.paymaster ?? zeroAddress, ambirePaymaster))
    return;
  const [calls] = decodeFunctionData({ abi: walletAbi, data: operation.op.callData }).args;
  if (calls.length !== 2) return;
  const data = calls[0][2];
  if (
    expected &&
    (expected.chainId !== 8453 ||
      expected.value !== 0n ||
      !same(expected.to, escrow) ||
      !same(expected.data, data) ||
      !attempt.payeeHash)
  )
    return;
  const call = decodeFunctionData({ abi, data });
  if (call.functionName !== "createDeposit") return;
  const decoded = listing.parse(call.args?.[0]);
  const payee = decoded.paymentMethodData[0].payeeDetails as Hex;
  if (same(payee, zeroHash) || (attempt.payeeHash && !same(payee, attempt.payeeHash))) return;
  const rate = decoded.currencies[0][0].minConversionRate;
  const oracle = followingRate(currency, rate)?.oracleRateConfig;
  if (!oracle && rate !== 10n ** 18n) return;
  const method = config.rails[rail].paymentMethodHash as Hex,
    code = resolveFiatCurrencyBytes32(currency);
  const gate = getGatingServiceAddress(8453, environment),
    guardian = contracts.addresses.intentGuardian ?? zeroAddress;
  const range = { min: amount < SMALLEST_PURCHASE ? amount : SMALLEST_PURCHASE, max: amount };
  const params = {
    token,
    amount,
    intentAmountRange: range,
    paymentMethods: [method],
    paymentMethodData: [{ intentGatingService: gate, payeeDetails: payee, data: "0x" }],
    currencies: [
      [
        {
          code,
          minConversionRate: rate,
          oracleRateConfig: oracle ?? {
            adapter: zeroAddress,
            adapterConfig: "0x",
            spreadBps: 0,
            maxStaleness: 0,
          },
        },
      ],
    ],
    delegate: zeroAddress,
    intentGuardian: guardian,
    retainOnEmpty: true,
  };
  const canonical = appendAttributionToCalldata(
    encodeFunctionData({ abi, functionName: "createDeposit", args: [params] }),
    PEER_REFERRAL_CODE ? "peer-ref-" + normalizeReferralCode(PEER_REFERRAL_CODE) : undefined,
  );
  if (!same(canonical, data)) return;
  const feeCall = decodeFunctionData({ abi: erc20Abi, data: calls[1][2] });
  if (feeCall.functionName !== "transfer") return;
  const fee = feeCall.args[1];
  if (fee <= 0n || fee >= amount) return;
  const payment = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [feeCollector, fee],
  });
  if (
    !same(
      operation.op.callData,
      encodeFunctionData({
        abi: walletAbi,
        functionName: "executeBySender",
        args: [
          [
            [escrow, 0n, data],
            [token, 0n, payment],
          ],
        ],
      }),
    )
  )
    return;

  // The receipt must contain exactly the expected escrow events and two
  // ordered token movements inside this operation, including the wallet fee.
  const logs = receipt.logs.filter((l) => same(l.address, token) || same(l.address, escrow));
  if (logs.some((l) => l.logIndex! <= operation.start || l.logIndex! >= operation.end)) return;
  const transfers = logs.filter((l) => same(l.address, token));
  const events = logs.filter((l) => same(l.address, escrow));
  if (transfers.length !== 2 || logs.at(-1) !== transfers[1]) return;
  const received = events.find((l) =>
    same(l.topics[0], encodeEventTopics({ abi, eventName: "DepositReceived" })[0] as Hex),
  );
  if (!received || !/^0x[0-9a-f]{64}$/i.test(received.topics[1])) return;
  const depositId = BigInt(received.topics[1]);
  function matches(
    log: (typeof logs)[number],
    eventName: string,
    args: Record<string, unknown>,
    values: unknown[],
    source = abi,
  ) {
    const event = source.find((e) => e.type === "event" && e.name === eventName) as AbiEvent;
    const topics = encodeEventTopics({ abi: [event], eventName, args }) as Hex[];
    return (
      topics.length === log.topics.length &&
      topics.every((t, i) => same(t, log.topics[i])) &&
      same(
        log.data,
        encodeAbiParameters(
          event.inputs.filter((i) => !i.indexed),
          values,
        ),
      )
    );
  }
  if (
    !matches(transfers[0], "Transfer", { from: owner, to: escrow }, [amount], erc20Abi) ||
    !matches(transfers[1], "Transfer", { from: owner, to: feeCollector }, [fee], erc20Abi)
  )
    return;
  const required = new Map<string, [Record<string, unknown>, unknown[]]>([
    [
      "DepositReceived",
      [{ depositId, depositor: owner, token }, [amount, range, zeroAddress, guardian]],
    ],
    [
      "DepositPaymentMethodAdded",
      [{ depositId, paymentMethod: method, payeeDetails: payee }, [gate]],
    ],
    ["DepositCurrencyAdded", [{ depositId, paymentMethod: method, currency: code }, [rate]]],
  ]);
  if (oracle) {
    // The pinned Base Chainlink adapter takes ABI-encoded (address, bool)
    // but emits its normalized feed with decimals in a packed 22-byte value.
    if (currency !== "EUR" && currency !== "GBP") return;
    const feed = getSpreadOracleConfig(currency);
    if (feed?.kind !== "oracle_chainlink" || !same(feed.adapter, oracle.adapter)) return;
    const normalized = encodePacked(
      ["address", "uint8", "bool"],
      [feed.feed, feed.decimals, feed.invert],
    );
    required.set("DepositOracleRateConfigSet", [
      { depositId, paymentMethod: method, currencyCode: code },
      [oracle.adapter, normalized, oracle.spreadBps, oracle.maxStaleness],
    ]);
  }
  const optional = new Map<string, [Record<string, unknown>, unknown[]]>([
    ["DepositRetainOnEmptyUpdated", [{ depositId }, [true]]],
    ["DepositAcceptingIntentsUpdated", [{ depositId }, [true]]],
    ["DepositPaymentMethodActiveUpdated", [{ depositId, paymentMethod: method }, [true]]],
  ]);
  for (const log of events) {
    const match = [...required, ...optional].find(([name, [args, values]]) =>
      matches(log, name, args, values),
    );
    if (!match) return;
    required.delete(match[0]);
    optional.delete(match[0]);
  }
  if (required.size) return;
  return {
    depositId: String(depositId),
    amount: String(amount),
    currency,
    creationBlock: { number: receipt.blockNumber, hash: block.hash },
  };
}
