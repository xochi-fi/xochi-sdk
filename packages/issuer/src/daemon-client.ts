/**
 * Client for the `@xochi/provider` signing daemon (`daemon/README.md`), the
 * only place the credential signer's key is used. The issuer holds no signing
 * key: it sends the publication to `POST /sign-credential-root` over loopback
 * with the daemon's credential-root bearer key, and releases nothing the
 * daemon returns until it has checked it:
 *
 * - the digest equals the EIP-712 digest computed here for the same publication;
 * - the signature recovers to the daemon's key, which is the signer the Oracle
 *   names for this provider (`getCredentialSigner`, checked by the caller).
 *
 * Each digest is signed once (the daemon's persistent ledger answers a repeat
 * with `409 REPLAY_REFUSED`), so a retry needs a new window or a new root.
 */

import { credentialRootRequestDigest } from "@xochi/provider";
import { bytesToHex, getAddress, keccak256, recoverAddress, type Address, type Hex } from "viem";
import { z } from "zod";

const TIMEOUT_MS = 15_000;

const hex = (length: number) =>
  z
    .string()
    .regex(new RegExp(`^0x[0-9a-fA-F]{${String(length)}}$`))
    .transform((value) => value.toLowerCase() as Hex);

const PubkeyResponseSchema = z.object({
  signerPubkeyHash: hex(64),
  pubkeyX: hex(64),
  pubkeyY: hex(64),
});

const SignResponseSchema = z.object({
  signature: hex(130),
  digest: hex(64),
  signer: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .transform((value) => getAddress(value)),
});

export interface DaemonIdentity {
  signer: Address;
  signerPubkeyHash: Hex;
}

export interface RootPublicationRequest {
  chainId: number;
  oracle: Address;
  providerId: number;
  root: Hex;
  cid: string;
  notBefore: bigint;
  notAfter: bigint;
}

/** The daemon answered with an error status; `code` is its machine-readable code. */
export class DaemonError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DaemonError";
    this.status = status;
    this.code = code;
  }
}

export class SigningDaemonClient {
  private readonly baseUrl: string;
  private readonly rootApiKey: string;

  constructor(baseUrl: string, rootApiKey: string) {
    this.baseUrl = baseUrl;
    this.rootApiKey = rootApiKey;
  }

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${this.rootApiKey}`,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch (cause) {
      throw new DaemonError(
        response.status,
        undefined,
        `signing daemon ${path} answered ${String(response.status)} with a non-JSON body`,
        { cause },
      );
    }
    if (!response.ok) {
      const record = (typeof body === "object" && body !== null ? body : {}) as Record<
        string,
        unknown
      >;
      const code = typeof record.code === "string" ? record.code : undefined;
      const error = typeof record.error === "string" ? record.error : "";
      throw new DaemonError(
        response.status,
        code,
        `signing daemon ${path} refused (${String(response.status)} ${code ?? "?"}) ${error}`.trim(),
      );
    }
    return body;
  }

  /** `GET /healthz`: resolves while the daemon's custody can sign. */
  async checkHealth(): Promise<void> {
    await this.request("/healthz");
  }

  /** The daemon key's identity: its address (credential-root signer) and pubkey hash. */
  async identity(): Promise<DaemonIdentity> {
    const body = PubkeyResponseSchema.parse(await this.request("/pubkey-hash"));
    const signer = getAddress(
      `0x${keccak256(`0x${body.pubkeyX.slice(2)}${body.pubkeyY.slice(2)}`).slice(-40)}`,
    );
    return { signer, signerPubkeyHash: body.signerPubkeyHash };
  }

  /** Have the daemon sign one publication; returns the 65-byte signature after checking it. */
  async signCredentialRoot(publication: RootPublicationRequest, signer: Address): Promise<Hex> {
    const expectedDigest = bytesToHex(
      credentialRootRequestDigest({
        chainId: BigInt(publication.chainId),
        oracleAddress: publication.oracle,
        providerId: BigInt(publication.providerId),
        root: publication.root,
        cid: publication.cid,
        notBefore: publication.notBefore,
        notAfter: publication.notAfter,
      }),
    );
    const body = SignResponseSchema.parse(
      await this.request("/sign-credential-root", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: String(publication.chainId),
          oracleAddress: publication.oracle,
          providerId: String(publication.providerId),
          root: publication.root,
          cid: publication.cid,
          notBefore: publication.notBefore.toString(),
          notAfter: publication.notAfter.toString(),
        }),
      }),
    );
    if (body.digest !== expectedDigest) {
      throw new Error(`signing daemon signed digest ${body.digest}, expected ${expectedDigest}`);
    }
    if (body.signer !== signer) {
      throw new Error(`signing daemon key is ${body.signer}, expected ${signer}`);
    }
    const recovered = await recoverAddress({ hash: expectedDigest, signature: body.signature });
    if (recovered !== signer) {
      throw new Error(`signing daemon signature recovers to ${recovered}, not ${signer}`);
    }
    return body.signature;
  }
}
