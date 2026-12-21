import { sha256 } from "viem";
import { z } from "zod";
import { readCappedText } from "./redact.js";

const HEADER = "X-Xochi-Relay-Proof";
const replySchema = z.object({
  relay_proof: z.object({
    challenge: z.string().regex(/^\d{10}\.[0-9a-f]{32}\.[0-9a-f]{64}$/),
    difficulty: z.literal(19),
    expires: z.number().int(),
  }),
});

async function solve(challenge: string, checkCurrent: () => void): Promise<string> {
  const encoder = new TextEncoder();
  const input = encoder.encode(`${challenge}:00000000`);
  for (let nonce = 0; nonce < 2 ** 25; nonce += 1) {
    if (nonce % 4096 === 0) {
      checkCurrent();
      if (nonce > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      checkCurrent();
    }
    const suffix = nonce.toString(16).padStart(8, "0");
    input.set(encoder.encode(suffix), input.length - 8);
    const digest = sha256(input, "bytes");
    if (digest[0] === 0 && digest[1] === 0 && (digest[2] ?? 255) < 32) {
      return `${challenge}:${suffix}`;
    }
  }
  throw new Error("Relay proof could not be completed. Retry the same request.");
}

/**
 * HTTP 428 challenge/retry for a specific API and proof scope. Use one instance
 * per SIWE ceremony family or per Tron allocation request. Bodies must be
 * replayable strings. The resend uses the exact original URL and request.
 */
export function createRelayProofFetch(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  apiUrl: string,
): (url: string, init: RequestInit, assertCurrent?: () => void) => Promise<Response> {
  const origin = URL.canParse(apiUrl) ? new URL(apiUrl).origin : undefined;
  let solved: { answer: string; expires: number } | undefined;

  return async (url, init, assertCurrent) => {
    const checkCurrent = () => {
      init.signal?.throwIfAborted();
      assertCurrent?.();
    };
    checkCurrent();
    if (origin === undefined || !URL.canParse(url, apiUrl) || typeof init.body !== "string") {
      return fetcher(url, init);
    }
    const endpoint = new URL(url, apiUrl);
    if (endpoint.origin !== origin) {
      return fetcher(url, init);
    }

    const withProof = (answer: string): RequestInit => {
      const headers = new Headers(init.headers);
      headers.set(HEADER, answer);
      // The proof header must never be followed through a redirect.
      return { ...init, headers, redirect: "manual" };
    };
    const response = await fetcher(
      url,
      solved && solved.expires > Date.now() / 1000 ? withProof(solved.answer) : init,
    );
    if (response.status !== 428 || response.redirected || response.url !== endpoint.href) {
      return response;
    }

    const { text, truncated } = await readCappedText(response);
    let parsed: unknown;
    if (!truncated) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // Keep ordinary 428 responses on the caller's existing error path.
      }
    }
    const challenge = replySchema.safeParse(parsed);
    const expires = challenge.success ? challenge.data.relay_proof.expires : 0;
    const now = Math.floor(Date.now() / 1000);
    if (
      !challenge.success ||
      !challenge.data.relay_proof.challenge.startsWith(`${expires}.`) ||
      expires <= now ||
      expires > now + 3660
    ) {
      const restored = new Response(text, { status: 428, headers: response.headers });
      Object.defineProperty(restored, "url", { value: response.url });
      return restored;
    }

    const answer = await solve(challenge.data.relay_proof.challenge, checkCurrent);
    checkCurrent();
    if (expires <= Date.now() / 1000)
      throw new Error("Relay proof expired. Retry the same request.");
    solved = { answer, expires };
    return fetcher(url, withProof(answer));
  };
}
