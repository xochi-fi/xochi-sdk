/** The held-move client: two POSTs, every answer parsed before use. */

import {
  HELD_PREPARE_PATH,
  HELD_SUBMIT_PATH,
  heldPrepareSchema,
  heldRefusalSchema,
  heldSubmitSchema,
  type HeldPrepared,
  type HeldPrepareRequest,
  type HeldRefusal,
  type HeldSubmitRequest,
  type HeldSubmitted,
} from "./wire.js";

export type HeldPost = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>;

export type HeldAnswer<T> =
  | { ok: true; data: T }
  | { ok: false; refusal: HeldRefusal; retryAfter?: number }
  | { ok: false; refusal: null; offline: boolean };

export interface HeldMoveClient {
  prepare: (request: HeldPrepareRequest) => Promise<HeldAnswer<HeldPrepared>>;
  submit: (request: HeldSubmitRequest) => Promise<HeldAnswer<HeldSubmitted>>;
}

const offline = (): HeldAnswer<never> => ({ ok: false, refusal: null, offline: true });
const unknown = (): HeldAnswer<never> => ({ ok: false, refusal: null, offline: false });

function refusalOf(body: unknown): HeldAnswer<never> | null {
  const parsed = heldRefusalSchema.safeParse(
    typeof body === "object" && body !== null && "error" in body ? body.error : body,
  );
  if (!parsed.success) return null;
  const { code, retryAfter } = parsed.data;
  return retryAfter === undefined
    ? { ok: false, refusal: code }
    : { ok: false, refusal: code, retryAfter };
}

async function call<T>(
  post: HeldPost,
  path: string,
  body: unknown,
  parse: (value: unknown) => { success: true; data: T } | { success: false },
): Promise<HeldAnswer<T>> {
  let answer: { status: number; body: unknown };
  try {
    answer = await post(path, body);
  } catch {
    return offline();
  }
  if (answer.status >= 200 && answer.status < 300) {
    const parsed = parse(answer.body);
    return parsed.success ? { ok: true, data: parsed.data } : unknown();
  }
  return refusalOf(answer.body) ?? unknown();
}

export function createHeldMoveClient(post: HeldPost): HeldMoveClient {
  return {
    prepare: (request) =>
      call(post, HELD_PREPARE_PATH, request, (value) => heldPrepareSchema.safeParse(value)),
    submit: (request) =>
      call(post, HELD_SUBMIT_PATH, request, (value) => heldSubmitSchema.safeParse(value)),
  };
}
