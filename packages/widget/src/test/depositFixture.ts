import {
  appendAttributionToCalldata,
  getContracts,
  getSpreadOracleConfig,
  getGatingServiceAddress,
  resolveFiatCurrencyBytes32,
} from "@zkp2p/sdk";
import {
  encodeAbiParameters,
  concatHex,
  numberToHex,
  encodeEventTopics,
  encodeFunctionData,
  erc20Abi,
  pad,
  zeroAddress,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import { peerConfiguration } from "../ramp/peer/discovery.js";
import { followingRate } from "../ramp/peer/marketRate.js";
import { approvalFixture } from "./approvalFixture.js";
export function depositFixture(
  owner: Address,
  hash: Hex,
  time = Date.now(),
  collector?: Address,
  currency: "USD" | "EUR" | "GBP" = "USD",
  variant: {
    payee?: Hex;
    call?: Hex;
    event?: Hex;
    spread?: number;
    staleness?: number;
    adapter?: Address;
  } = {},
) {
  const config = peerConfiguration(),
    contracts = getContracts(8453, "production"),
    abi = contracts.abis.escrowV2!;
  const token = config.settlement.asset_id as Address,
    escrow = config.escrow as Address;
  const id = 123n,
    amount = 25000000n,
    range = { min: 1000000n, max: amount },
    method = config.rails.wise.paymentMethodHash as Hex,
    payee = variant.payee ?? pad("0xcc"),
    gate = getGatingServiceAddress(8453, "production"),
    guardian = contracts.addresses.intentGuardian ?? zeroAddress;
  const following = followingRate(currency, 10n ** 18n);
  const code = resolveFiatCurrencyBytes32(currency),
    rate = following?.minConversionRate ?? 10n ** 18n;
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
          oracleRateConfig: following
            ? {
                ...following.oracleRateConfig,
                adapterConfig: variant.call ?? following.oracleRateConfig.adapterConfig,
              }
            : {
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
  const data = appendAttributionToCalldata(
    encodeFunctionData({ abi, functionName: "createDeposit", args: [params] }),
  );
  const plan = { to: escrow, data, chainId: 8453, value: 0n };
  const f = approvalFixture(owner, hash, time, { approvalData: data, target: escrow, collector });
  function emit(name: string, args: Record<string, unknown>, values: unknown[], logIndex: number) {
    const event = abi.find((e) => e.type === "event" && e.name === name) as AbiEvent;
    return {
      ...f.approval,
      address: escrow,
      topics: encodeEventTopics({ abi: [event], eventName: name, args }) as Hex[],
      data: encodeAbiParameters(
        event.inputs.filter((i) => !i.indexed),
        values,
      ),
      logIndex,
    };
  }
  const received = emit(
    "DepositReceived",
    { depositId: id, depositor: owner, token },
    [amount, range, zeroAddress, guardian],
    6,
  );
  const added = emit(
    "DepositPaymentMethodAdded",
    { depositId: id, paymentMethod: method, payeeDetails: payee },
    [gate],
    7,
  );
  const listed = emit(
    "DepositCurrencyAdded",
    { depositId: id, paymentMethod: method, currency: code },
    [rate],
    8,
  );
  const movement = {
    ...f.approval,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: owner, to: escrow },
    }) as Hex[],
    logIndex: 9,
  };
  f.transfer.logIndex = 10;
  f.event.logIndex = 11;
  f.receipt.logs = [f.before, received, added, listed, movement, f.transfer, f.event];
  if (following) {
    const oracle = following.oracleRateConfig;
    const feed = getSpreadOracleConfig(currency)!;
    // The creation event stores the normalized feed, decimals and direction.
    const normalized = concatHex([
      feed.feed as Hex,
      numberToHex(feed.decimals, { size: 1 }),
      feed.invert ? "0x01" : "0x00",
    ]);
    f.receipt.logs.splice(
      4,
      0,
      emit(
        "DepositOracleRateConfigSet",
        { depositId: id, paymentMethod: method, currencyCode: code },
        [
          variant.adapter ?? oracle.adapter,
          variant.event ?? normalized,
          variant.spread ?? oracle.spreadBps,
          variant.staleness ?? oracle.maxStaleness,
        ],
        9,
      ),
    );
    f.receipt.logs.forEach((log, i) => (log.logIndex = i + 5));
  }
  return { ...f, plan, received, added, listed, movement, payee, escrow };
}
