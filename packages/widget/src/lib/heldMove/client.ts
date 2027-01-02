import { z } from "zod";
/** The held-move client: two POSTs, every answer parsed before use. */

import {
  HELD_CASHOUT_PREPARE_PATH,
  HELD_PREPARE_PATH,
  HELD_SUBMIT_PATH,
  heldPrepareSchema,
  heldRefusalSchema,
  heldSubmitSchema,
  type HeldCashoutRequest,
  type HeldPrepared,
  type HeldPrepareRequest,
  type HeldCode,
  type HeldSubmitRequest,
  type HeldSubmitted,
} from "./wire.js";

export type HeldPost = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>;

export type HeldAnswer<T> =
  | { ok: true; data: T }
  /**
   * `field`: the sale field a `sale_invalid` names. `unsent`: the answer says
   * `details.sent: false`, that no submit of this op ever went out.
   */
  | {
      ok: false;
      refusal: HeldCode;
      retryAfter?: number;
      status: number;
      field?: string;
      unsent?: true;
    }
  | { ok: false; refusal: null; offline: true }
  | { ok: false; refusal: null; offline: false; retryAfter?: number; status?: number };

export interface HeldMoveClient {
  prepare: (request: HeldPrepareRequest) => Promise<HeldAnswer<HeldPrepared>>;
  prepareCashout: (request: HeldCashoutRequest) => Promise<HeldAnswer<HeldPrepared>>;
  submit: (request: HeldSubmitRequest) => Promise<HeldAnswer<HeldSubmitted>>;
}

const offline = (): HeldAnswer<never> => ({ ok: false, refusal: null, offline: true });
const unknown = (): HeldAnswer<never> => ({ ok: false, refusal: null, offline: false });

const retryAfterSchema = z.number().int().nonnegative().max(86_400);
const codeSchema = heldRefusalSchema.shape.code;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * A refusal in any shape the proxy has served: the Xochi API's `{error: "text",
 * error_category, retryAfter}` (xochi PR 1098), Riddler's `{error: {code, details: {reason}}}`
 * and the earlier `{error: {code, retryAfter}}`. The most specific known code wins:
 * `details.reason`, then `error_category`, then `error.code`.
 */
function refusalOf(status: number, body: unknown): HeldAnswer<never> {
  const error = field(body, "error");
  const codes = [
    field(field(body, "details"), "reason"),
    field(field(error, "details"), "reason"),
    field(body, "error_category"),
    field(error, "code"),
  ];
  const code = codes.map((value) => codeSchema.safeParse(value)).find((parsed) => parsed.success);
  const wait = [
    field(body, "retryAfter"),
    field(error, "retryAfter"),
    field(field(body, "details"), "retryAfter"),
    field(field(error, "details"), "retryAfter"),
  ]
    .map((value) => retryAfterSchema.safeParse(value))
    .find((parsed) => parsed.success)?.data;
  const after = wait === undefined ? {} : { retryAfter: wait };
  const detail = (key: string) =>
    field(field(body, "details"), key) ?? field(field(error, "details"), key);
  const named = detail("field");
  return code?.success
    ? {
        ok: false,
        refusal: code.data,
        status,
        ...after,
        ...(typeof named === "string" && { field: named }),
        ...(detail("sent") === false && { unsent: true as const }),
      }
    : { ok: false, refusal: null, offline: false, status, ...after };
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
  return refusalOf(answer.status, answer.body);
}

export function createHeldMoveClient(post: HeldPost): HeldMoveClient {
  return {
    prepare: (request) =>
      call(post, HELD_PREPARE_PATH, request, (value) => heldPrepareSchema.safeParse(value)),
    prepareCashout: (request) =>
      call(post, HELD_CASHOUT_PREPARE_PATH, request, (value) => heldPrepareSchema.safeParse(value)),
    submit: (request) =>
      call(post, HELD_SUBMIT_PATH, request, (value) => heldSubmitSchema.safeParse(value)),
  };
}
