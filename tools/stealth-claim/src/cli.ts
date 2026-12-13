#!/usr/bin/env node
// xochi-stealth-claim: find and claim a Xochi stealth payment with no Xochi or Riddler
// service. Guide: docs/guides/claim-without-xochi.md.
//
// Rules: it prints transactions and sends nothing unless --broadcast is given; it reads keys
// from env vars or files only (never argv) and never sends, prints or stores a private key.
// The only network endpoints are the ones you pass (--rpc, --bundler, --paymaster, --l1-rpc).

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ethers } from "ethers";
import { restealthDestination, type StealthKeys } from "@xochi/signer";
import { recoverStealthKey, toJson, type StealthKey } from "./common.js";
import { broadcastEoaClaim, buildEoaClaim } from "./eoa.js";
import { buildForceInclusion } from "./force.js";
import {
  DEFAULT_SIGNATURE_ENV,
  STEALTH_DERIVE_MESSAGE,
  describeKeys,
  loadKeys,
  type KeySource,
} from "./keys.js";
import { broadcastLegacyClaim, buildLegacyClaim } from "./legacy.js";
import { scan } from "./scan.js";
import { broadcastUserOpClaim, buildUserOpClaim } from "./userop.js";

export const USAGE = `xochi-stealth-claim <command> [options]

Commands
  keys                       print the message to sign; with a key source, the meta-address
  scan                       find your payments in the ERC-5564 announcer logs
  claim eoa                  path (a): P' sends transfer() itself (fund P' with gas first)
  claim userop               path (b): gasless 7702 UserOp via any bundler + ERC-7677 paymaster
  claim legacy               SimpleAccount payout: depositTo + handleOps, you are the bundler
  force-include              last resort: the L1 transaction that forces the claim in

Key source (secrets never on the command line)
  --signature-env NAME       env var with the wallet's signature (default ${DEFAULT_SIGNATURE_ENV})
  --signature-file PATH      file with that signature
  --wallet-key-env NAME      env var with the wallet's private key; signs the message locally

Common
  --rpc URL --chain-id N     the chain the payment is on
  --stealth-address ADDR     P' (scan's stealthEOA)     --ephemeral-pub HEX
  --token ADDR --to ADDR     what to claim and where    [--amount BASE_UNITS] (default: all)
  --to restealth             a fresh stealth address of your own keys (SPEC 2.4); scan finds it
  --broadcast                send; without it nothing is sent

scan:          --from-block N [--to-block N] [--chunk N] [--announcer ADDR]
claim userop:  --bundler URL --paymaster URL [--paymaster-context JSON]
claim legacy:  --account ADDR (--funder ADDR | --funder-key-env NAME) [--factory ADDR] [--salt N]
               [--verification-gas N] [--call-gas N] [--pre-verification-gas N]
force-include: --l1-rpc URL; 42161: --signed-tx HEX (claim eoa's signedTx); 8453: --token --to --amount
`;

const OPTIONS = {
  "signature-env": { type: "string" },
  "signature-file": { type: "string" },
  "wallet-key-env": { type: "string" },
  rpc: { type: "string" },
  "chain-id": { type: "string" },
  "from-block": { type: "string" },
  "to-block": { type: "string" },
  chunk: { type: "string" },
  announcer: { type: "string" },
  "stealth-address": { type: "string" },
  "ephemeral-pub": { type: "string" },
  token: { type: "string" },
  to: { type: "string" },
  amount: { type: "string" },
  bundler: { type: "string" },
  paymaster: { type: "string" },
  "paymaster-context": { type: "string" },
  account: { type: "string" },
  funder: { type: "string" },
  "funder-key-env": { type: "string" },
  factory: { type: "string" },
  salt: { type: "string" },
  "verification-gas": { type: "string" },
  "call-gas": { type: "string" },
  "pre-verification-gas": { type: "string" },
  "l1-rpc": { type: "string" },
  "signed-tx": { type: "string" },
  broadcast: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>["values"];

class UsageError extends Error {}

function need(values: Values, name: keyof Values): string {
  const value = values[name];
  if (typeof value !== "string" || !value) throw new UsageError(`--${name} is required`);
  return value;
}

function address(values: Values, name: keyof Values): string {
  const value = need(values, name);
  if (!ethers.isAddress(value)) throw new UsageError(`--${name} is not an address: ${value}`);
  return ethers.getAddress(value.toLowerCase());
}

/**
 * `--to`: an address, or `restealth` for the restealth destination of the payment's
 * `address(P')`, which `restealthDestination` refuses unless these keys recover it.
 */
function destination(values: Values, keys: StealthKeys, key: StealthKey): string {
  if (values.to === "restealth") {
    return ethers.getAddress(restealthDestination(keys, key.address).stealthAddress);
  }
  return address(values, "to");
}

const optBig = (v: string | undefined): bigint | undefined =>
  v === undefined ? undefined : BigInt(v);

function keySource(values: Values): KeySource {
  return {
    signatureEnv: values["signature-env"],
    signatureFile: values["signature-file"],
    walletKeyEnv: values["wallet-key-env"],
  };
}

function provider(url: string, chainId: number): ethers.JsonRpcProvider {
  // No response cache: back-to-back sends (depositTo, then handleOps) must see fresh nonces.
  return new ethers.JsonRpcProvider(url, chainId, { staticNetwork: true, cacheTimeout: -1 });
}

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Runs one command; returns the JSON-able result it printed (for tests). */
export async function run(argv: string[], io: Io): Promise<unknown> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
  });
  const [command, sub] = positionals;
  if (values.help || !command) {
    io.out(USAGE);
    return null;
  }
  const print = (result: unknown): unknown => {
    io.out(toJson(result));
    return result;
  };
  const note = (text: string): void => io.err(text);
  // After --broadcast: prints the outcome; returns the built claim with it.
  const sent_ = (built: object, broadcast: unknown): unknown => {
    print({ broadcast });
    return { ...built, broadcast };
  };

  if (command === "keys") {
    const hasSource =
      values["wallet-key-env"] ||
      values["signature-file"] ||
      process.env[values["signature-env"] ?? DEFAULT_SIGNATURE_ENV];
    if (!hasSource) {
      return print({
        message: STEALTH_DERIVE_MESSAGE,
        next: `personal_sign this exact message with the wallet that received, then put the signature in ${DEFAULT_SIGNATURE_ENV}`,
      });
    }
    return print(describeKeys(await loadKeys(keySource(values))));
  }

  const chainId = Number(need(values, "chain-id"));
  if (!Number.isSafeInteger(chainId) || chainId <= 0)
    throw new UsageError("--chain-id must be > 0");
  const keys = await loadKeys(keySource(values));

  if (command === "scan") {
    const results = await scan(provider(need(values, "rpc"), chainId), chainId, keys, {
      fromBlock: Number(need(values, "from-block")),
      toBlock: values["to-block"] ? Number(values["to-block"]) : undefined,
      chunk: values.chunk ? Number(values.chunk) : undefined,
      announcer: values.announcer,
    });
    note(`${results.length} payment(s) found`);
    return print(results);
  }

  const key = recoverStealthKey(
    keys,
    need(values, "ephemeral-pub"),
    address(values, "stealth-address"),
  );

  if (command === "force-include") {
    const l1 = provider(need(values, "l1-rpc"), 1);
    const result = await buildForceInclusion({
      l1Provider: l1,
      chainId,
      key,
      signedL2Tx: values["signed-tx"],
      token: values.token,
      to: values.to === undefined ? undefined : destination(values, keys, key),
      amount: optBig(values.amount),
    });
    print(result);
    if (!values.broadcast) return result;
    if (result.fundWei > 0n) {
      throw new Error(
        `${result.from} needs ${result.fundWei} more wei on L1, from an unlinked source`,
      );
    }
    const sent = await l1.broadcastTransaction(result.signedL1Tx);
    return sent_(result, { txHash: (await sent.wait())?.hash ?? sent.hash });
  }

  if (command !== "claim") throw new UsageError(`unknown command ${command}`);
  const rpcProvider = provider(need(values, "rpc"), chainId);
  const token = address(values, "token");
  const to = destination(values, keys, key);
  const amount = optBig(values.amount);

  if (sub === "eoa") {
    const claim = await buildEoaClaim({ provider: rpcProvider, chainId, key, token, to, amount });
    if (claim.fundWei > 0n) {
      note(`fund ${claim.from} with at least ${claim.fundWei} wei from an unlinked source first`);
    }
    print(claim);
    if (!values.broadcast) return claim;
    return sent_(claim, await broadcastEoaClaim(rpcProvider, claim));
  }

  if (sub === "userop") {
    const bundlerUrl = need(values, "bundler");
    const context = values["paymaster-context"]
      ? (JSON.parse(values["paymaster-context"]) as Record<string, unknown>)
      : undefined;
    const claim = await buildUserOpClaim({
      provider: rpcProvider,
      chainId,
      key,
      token,
      to,
      amount,
      bundlerUrl,
      paymasterUrl: need(values, "paymaster"),
      paymasterContext: context,
    });
    print(claim);
    if (!values.broadcast) return claim;
    try {
      return sent_(claim, await broadcastUserOpClaim(bundlerUrl, claim));
    } catch (err) {
      if (claim.delegates) {
        note("if the bundler refused a stale authorization nonce, run the same command again");
      }
      throw err;
    }
  }

  if (sub === "legacy") {
    const funderKeyEnv = values["funder-key-env"];
    let funderWallet: ethers.Wallet | undefined;
    if (funderKeyEnv) {
      const secret = process.env[funderKeyEnv];
      if (!secret) throw new UsageError(`env ${funderKeyEnv} is empty`);
      funderWallet = new ethers.Wallet(secret.trim());
    }
    const funder = funderWallet?.address ?? address(values, "funder");
    const claim = await buildLegacyClaim({
      provider: rpcProvider,
      chainId,
      key,
      account: address(values, "account"),
      factory: values.factory,
      salt: optBig(values.salt),
      token,
      to,
      amount,
      funder,
      verificationGasLimit: optBig(values["verification-gas"]),
      callGasLimit: optBig(values["call-gas"]),
      preVerificationGas: optBig(values["pre-verification-gas"]),
    });
    print(claim);
    if (!values.broadcast) return claim;
    if (!funderWallet) throw new UsageError("--broadcast needs --funder-key-env");
    return sent_(claim, await broadcastLegacyClaim(rpcProvider, funderWallet, claim));
  }

  throw new UsageError(`unknown claim path ${sub ?? "(none)"}: eoa, userop or legacy`);
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  run(process.argv.slice(2), {
    out: (text) => process.stdout.write(text + "\n"),
    err: (text) => process.stderr.write(text + "\n"),
  }).catch((err: unknown) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof UsageError) process.stderr.write("\n" + USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  });
}
