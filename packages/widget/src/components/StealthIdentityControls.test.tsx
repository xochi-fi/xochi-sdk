// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StealthIdentityControls } from "./StealthIdentityControls.js";
import type { UseStealthReturn } from "../hooks/useStealth.js";
import { STEALTH_IDENTITY_ACTION_COPY as copy } from "../lib/stealthIdentityCopy.js";

const state = vi.hoisted(() => ({
  enrollment: false,
  recovery: false,
  identity: {
    hasV2Identity: false,
    identityStorageUnknown: false,
    identitySetupRequired: true,
    getHistoricalKeys: () => null,
    createIdentity: vi.fn<UseStealthReturn["createIdentity"]>(),
    recoverIdentity: vi.fn<UseStealthReturn["recoverIdentity"]>(),
  },
}));
vi.mock("../config.js", () => ({
  get STEALTH_IDENTITY_V2_LIVE() {
    return state.enrollment;
  },
  get STEALTH_IDENTITY_RECOVERY_LIVE() {
    return state.recovery;
  },
}));
vi.mock("../hooks/useStealth.js", () => ({ useStealth: () => state.identity }));
vi.mock("../lib/stealthIdentityPlatform.js", () => ({
  browserStealthEnrollmentBlocker: () => null,
}));

const handoff = { backup: '{"synthetic":true}', recoveryCode: "SAVE-THIS" };
const fixture = (text: string) =>
  Object.assign(new File([text], "test.json"), { text: async () => text });

beforeEach(() => {
  state.enrollment = false;
  state.recovery = false;
  state.identity.createIdentity.mockReset();
  state.identity.recoverIdentity.mockReset();
});
afterEach(cleanup);

describe("mounted Stealth identity controls", () => {
  it("does not expose recovery or setup by default and enables recovery separately", () => {
    const { rerender } = render(<StealthIdentityControls allowHistorical />);
    expect(screen.queryByRole("button", { name: copy.restore })).toBeNull();
    state.recovery = true;
    rerender(<StealthIdentityControls allowHistorical />);
    expect(screen.getByRole("button", { name: copy.restore })).toBeDefined();
    expect(screen.queryByRole("button", { name: copy.setup })).toBeNull();
  });

  it("confirms only after reselecting the exact backup and re-entering the full code", async () => {
    state.enrollment = true;
    const complete = vi.fn();
    state.identity.createIdentity.mockImplementation(async (confirm) => {
      const confirmed = await confirm(handoff);
      complete(confirmed);
      return confirmed;
    });
    render(<StealthIdentityControls />);
    fireEvent.click(screen.getByRole("button", { name: copy.setup }));
    const saved = screen.getByRole("button", { name: copy.saved }) as HTMLButtonElement;
    const file = screen.getByLabelText(copy.savedFile);
    expect(saved.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(copy.savedCode), {
      target: { value: handoff.recoveryCode },
    });
    await act(async () => fireEvent.change(file, { target: { files: [fixture("{}")] } }));
    expect(saved.disabled).toBe(true);
    await act(async () => fireEvent.change(file, { target: { files: [fixture(handoff.backup)] } }));
    fireEvent.change(screen.getByLabelText(copy.savedCode), { target: { value: "SAVE" } });
    expect(saved.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(copy.savedCode), {
      target: { value: handoff.recoveryCode },
    });
    await act(async () => fireEvent.click(saved));
    expect(complete).toHaveBeenCalledWith(true);
  });

  it("cancels a pending restored identity and clears its preview when the authority aborts", async () => {
    state.recovery = true;
    const authority = new AbortController();
    const acknowledge = vi.fn();
    state.identity.recoverIdentity.mockImplementation(async (_backup, _code, confirm, next) => {
      const accepted = await confirm("st:eth:0xsynthetic", authority.signal);
      acknowledge(accepted);
      return accepted && next(handoff, authority.signal);
    });
    render(<StealthIdentityControls />);
    fireEvent.click(screen.getByRole("button", { name: copy.restore }));
    await act(async () =>
      fireEvent.change(screen.getByLabelText(copy.backupFile), {
        target: { files: [fixture(handoff.backup)] },
      }),
    );
    fireEvent.change(screen.getByLabelText(copy.code), { target: { value: "test" } });
    fireEvent.click(screen.getByRole("button", { name: copy.restore }));
    expect(await screen.findByText("st:eth:0xsynthetic")).toBeDefined();
    await act(async () => authority.abort());
    expect(acknowledge).toHaveBeenCalledWith(false);
    expect(screen.queryByText("st:eth:0xsynthetic")).toBeNull();
  });
});
