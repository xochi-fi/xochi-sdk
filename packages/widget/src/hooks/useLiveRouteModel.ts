/**
 * `resolveRouteModel` for a component, kept current with the clock: when the
 * model says a readiness hint can lapse (`nextReadinessChange`, the earliest
 * future `valid_until` of a freshly unavailable row), one timeout rebuilds
 * the model just after it, so nothing derived from it stays grey past expiry.
 * New data or unmount clears the pending timeout (`useTimeoutAt`).
 */

import { useMemo, useReducer } from "react";
import {
  resolveRouteModel,
  type CapabilityState,
  type ResolvedRouteModel,
  type RouteModelOptions,
  type SolverCapabilities,
} from "@xochi/client";
import { useTimeoutAt } from "./useTimeoutAt.js";

export function useLiveRouteModel(
  capabilities: SolverCapabilities,
  state: CapabilityState,
  options: RouteModelOptions,
): ResolvedRouteModel {
  const [epoch, bump] = useReducer((n: number) => n + 1, 0);
  const model = useMemo(
    () => resolveRouteModel(capabilities, state, options),
    // `epoch` only forces the rebuild; the model reads the clock itself.
    [capabilities, state, options, epoch],
  );
  const nextChange = useMemo(() => model.nextReadinessChange(), [model]);
  useTimeoutAt(nextChange, bump, epoch);
  return model;
}
