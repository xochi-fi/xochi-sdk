import { useEffect, useRef, useState } from "react";
import { STEALTH_IDENTITY_V2_LIVE, STEALTH_IDENTITY_RECOVERY_LIVE } from "../config.js";
import type { StealthHistoryRange } from "../lib/stealthHistory.js";
import { AddressValue } from "./AddressValue.js";
import { useStealth } from "../hooks/useStealth.js";
import type { StealthBackupHandoff } from "../lib/stealthIdentity.js";
import { STEALTH_IDENTITY_ACTION_COPY as copy } from "../lib/stealthIdentityCopy.js";
import { browserStealthEnrollmentBlocker } from "../lib/stealthIdentityPlatform.js";

const MAX_BACKUP_BYTES = 16_384;

type Step =
  | { kind: "identity"; metaAddress: string }
  | { kind: "backup"; handoff: StealthBackupHandoff };

async function readFile(file: File | undefined): Promise<string> {
  if (!file || file.size === 0 || file.size > MAX_BACKUP_BYTES) return "";
  try {
    return await file.text();
  } catch {
    return "";
  }
}

function downloadBackup(backup: string) {
  const url = URL.createObjectURL(new Blob([backup], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "xochi-stealth-backup.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Match the exact file from the handoff and require the complete recovery code. */
export function matchesSavedStealthBackup(
  handoff: StealthBackupHandoff,
  file: string,
  code: string,
): boolean {
  const normalizeCode = (value: string) => value.toUpperCase().replace(/[-\s]/gu, "");
  return file === handoff.backup && normalizeCode(code) === normalizeCode(handoff.recoveryCode);
}

export function StealthIdentityControls({
  allowHistorical = false,
  onScanHistory,
  scanning = false,
  chainId,
}: {
  allowHistorical?: boolean;
  onScanHistory?: (range: StealthHistoryRange) => Promise<void>;
  scanning?: boolean;
  chainId?: number;
}) {
  const stealth = useStealth();
  const [fromBlock, setFromBlock] = useState("");
  const [toBlock, setToBlock] = useState("");
  const [restore, setRestore] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [backup, setBackup] = useState("");
  const [code, setCode] = useState("");
  const [savedFile, setSavedFile] = useState("");
  const [savedCode, setSavedCode] = useState("");
  const [fileError, setFileError] = useState(false);
  const [showError, setShowError] = useState(false);
  const mounted = useRef(false);
  const resolveStep = useRef<((accepted: boolean) => void) | null>(null);
  const selectedFile = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      resolveStep.current?.(false);
    };
  }, []);

  const ask = (next: Step, signal?: AbortSignal): Promise<boolean> => {
    if (!mounted.current || signal?.aborted) return Promise.resolve(false);
    setSavedCode("");
    setSavedFile("");
    setStep(next);
    return new Promise((resolve) => {
      const abort = () => finish(false);
      const finish = (accepted: boolean) => {
        signal?.removeEventListener("abort", abort);
        resolveStep.current = null;
        if (mounted.current) {
          selectedFile.current++;
          setStep(null);
          setFileError(false);
          setSavedCode("");
          setSavedFile("");
        }
        resolve(accepted);
      };
      resolveStep.current = finish;
      signal?.addEventListener("abort", abort, { once: true });
    });
  };
  const confirmBackup = (handoff: StealthBackupHandoff, signal?: AbortSignal) =>
    ask({ kind: "backup", handoff }, signal);
  const pickFile = async (file: File | undefined, receivingBackup: boolean) => {
    const request = ++selectedFile.current;
    const value = await readFile(file);
    if (!mounted.current || request !== selectedFile.current) return;
    if (receivingBackup) setBackup(value);
    else setSavedFile(value);
    setFileError(!value);
  };
  const beginRestore = () => {
    setShowError(true);
    void stealth.recoverIdentity(
      backup,
      code,
      (metaAddress, signal) => ask({ kind: "identity", metaAddress }, signal),
      confirmBackup,
    );
    selectedFile.current++;
    setRestore(false);
    setBackup("");
    setCode("");
    setFileError(false);
  };

  const v2Visible =
    STEALTH_IDENTITY_V2_LIVE ||
    STEALTH_IDENTITY_RECOVERY_LIVE ||
    stealth.hasV2Identity ||
    stealth.identityStorageUnknown;
  if (!v2Visible) return null;
  const blocker = browserStealthEnrollmentBlocker();
  const canCreate =
    STEALTH_IDENTITY_V2_LIVE &&
    stealth.identitySetupRequired &&
    !stealth.hasV2Identity &&
    !stealth.identityStorageUnknown;
  const historicalReady = !!stealth.getHistoricalKeys() || stealth.identityVersion === 1;
  return (
    <section
      className={`send-review${step?.kind === "identity" ? " identity-check" : ""}`}
      aria-label="Stealth identity"
    >
      {stealth.identityReadOnly && <p className="send-note">{copy.readOnly}</p>}
      {blocker && (restore || canCreate) && <p className="send-note">{copy.unavailable}</p>}
      {!step && !restore && (
        <>
          {canCreate && (
            <button
              type="button"
              className="send-secondary"
              disabled={!!blocker || stealth.isLoading}
              onClick={() => {
                setShowError(true);
                void stealth.createIdentity(confirmBackup);
              }}
            >
              {copy.setup}
            </button>
          )}
          {STEALTH_IDENTITY_RECOVERY_LIVE && (
            <button
              type="button"
              className="send-secondary"
              disabled={stealth.isLoading}
              onClick={() => setRestore(true)}
            >
              {copy.restore}
            </button>
          )}
          {stealth.hasV2Identity && stealth.identityVersion !== 2 && (
            <button
              type="button"
              className="send-secondary"
              disabled={stealth.isLoading}
              onClick={() => {
                setShowError(true);
                void stealth.initializeKeys();
              }}
            >
              {copy.unlockPasskey}
            </button>
          )}
          {allowHistorical &&
            (STEALTH_IDENTITY_V2_LIVE || stealth.hasV2Identity || stealth.identityStorageUnknown) &&
            (historicalReady ? (
              <p role="status">{copy.historicalReady}</p>
            ) : (
              <>
                <p className="send-note">{copy.historicalWarning}</p>
                <button
                  type="button"
                  className="send-secondary"
                  disabled={stealth.isLoading}
                  onClick={() => {
                    setShowError(true);
                    void stealth.unlockHistoricalIdentity();
                  }}
                >
                  {copy.historical}
                </button>
              </>
            ))}
        </>
      )}
      {onScanHistory &&
        chainId !== undefined &&
        !step &&
        !restore &&
        (stealth.keysReady || historicalReady) && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!/^[0-9]{1,16}$/u.test(fromBlock) || !/^[0-9]{1,16}$/u.test(toBlock)) return;
              void onScanHistory({
                chainId,
                fromBlock: BigInt(fromBlock),
                toBlock: BigInt(toBlock),
              });
            }}
          >
            <label>
              {copy.fromBlock}
              <input
                inputMode="numeric"
                pattern="[0-9]{1,16}"
                required
                value={fromBlock}
                onChange={(event) => setFromBlock(event.target.value)}
              />
            </label>
            <label>
              {copy.toBlock}
              <input
                inputMode="numeric"
                pattern="[0-9]{1,16}"
                required
                value={toBlock}
                onChange={(event) => setToBlock(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="send-secondary"
              disabled={scanning || stealth.isLoading}
            >
              {copy.history}
            </button>
          </form>
        )}
      {restore && blocker && (
        <button type="button" className="send-secondary" onClick={() => setRestore(false)}>
          {copy.cancel}
        </button>
      )}
      {STEALTH_IDENTITY_RECOVERY_LIVE && restore && !blocker && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            beginRestore();
          }}
        >
          <label>
            {copy.backupFile}
            <input
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                setBackup("");
                void pickFile(event.target.files?.[0], true);
              }}
            />
          </label>
          <label>
            {copy.code}
            <input
              type="password"
              autoComplete="off"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="send-secondary"
            disabled={!backup || !code || !!blocker || stealth.isLoading}
          >
            {copy.restore}
          </button>
          <button
            type="button"
            onClick={() => {
              selectedFile.current++;
              setRestore(false);
              setBackup("");
              setCode("");
              setFileError(false);
            }}
          >
            {copy.cancel}
          </button>
        </form>
      )}
      {step?.kind === "identity" && (
        <>
          <h3 className="send-review__title">{copy.identity}</h3>
          <AddressValue value={step.metaAddress} label="Stealth address" boxed />
          <p className="send-note">{copy.identityWarning}</p>
          <button
            type="button"
            className="submit-btn send-cta"
            onClick={() => resolveStep.current?.(true)}
          >
            {copy.confirmIdentity}
          </button>
        </>
      )}
      {step?.kind === "backup" && (
        <>
          <strong>{copy.backup}</strong>
          <p>{copy.saveInstructions}</p>
          <code className="send-review__mono">{step.handoff.recoveryCode}</code>
          <button type="button" onClick={() => downloadBackup(step.handoff.backup)}>
            {copy.download}
          </button>
          <label>
            {copy.savedFile}
            <input
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                setSavedFile("");
                void pickFile(event.target.files?.[0], false);
              }}
            />
          </label>
          <label>
            {copy.savedCode}
            <input
              type="password"
              autoComplete="off"
              value={savedCode}
              onChange={(event) => setSavedCode(event.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!matchesSavedStealthBackup(step.handoff, savedFile, savedCode)}
            onClick={() => resolveStep.current?.(true)}
          >
            {copy.saved}
          </button>
        </>
      )}
      {step && (
        <button
          type="button"
          className="send-secondary"
          onClick={() => resolveStep.current?.(false)}
        >
          {copy.cancel}
        </button>
      )}
      {fileError && <p role="alert">{copy.invalidFile}</p>}
      {showError && stealth.error && <p role="status">{stealth.error}</p>}
    </section>
  );
}
