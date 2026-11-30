import { useCallback, useEffect, useState } from "react";

/**
 * LicensePanel (V2 unlock) — Kevin's mechanic: pay the $8.99 PayPal
 * link, get a license key by email, paste it here, V2 unlocks
 * locally. No account, no server check.
 *
 * Locked V2 features stay visible with the price and the pay link —
 * this panel is where the key goes. The free 0.7.x feature set is
 * never key-gated.
 *
 * The key format is "ed25519-1" — a signed RO2 token verified
 * locally against the embedded public key (see
 * apps/desktop/license.cjs and tools/keygen.cjs).
 */

export type LicenseStatus = {
  unlocked: boolean;
  edition: string | null;
  cohort: string | null;
  email: string | null;
  updatesUntil: string | null;
  updatesEligible: boolean | null;
  keyHint: string | null;
  unlockedAt: string | null;
  price: string;
  payLink: string;
  verifier: string;
};

export function useLicense() {
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/license", { cache: "no-store" });
      if (response.ok) setLicense((await response.json()) as LicenseStatus);
    } catch { /* next mount retries */ }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { license, refresh };
}

/** The visible-but-locked banner shown on V2 surfaces while locked. */
export function LockedBanner({ license }: { license: LicenseStatus | null }) {
  if (!license || license.unlocked) return null;
  return (
    <div className="license-banner" role="note">
      <b>V2 is locked.</b>
      <span>
        This is a V2 feature. Unlock everything for ${license.price}, one time:{" "}
        <a href={license.payLink} target="_blank" rel="noreferrer">pay at PayPal</a>,
        and Kevin emails your license key. Paste it under Connections → License.
      </span>
    </div>
  );
}

export function LicensePanel() {
  const { license, refresh } = useLicense();
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const unlock = async () => {
    if (!key.trim() || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/license/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: key.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "That key was not recognized."));
      setKey("");
      setMessage("Unlocked — V2 is on. Thank you!");
      void refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That key was not recognized.");
    } finally {
      setBusy(false);
    }
  };

  if (!license) return null;

  return (
    <section className="license-panel" aria-label="V2 license">
      {license.unlocked ? (
        <p className="license-on">
          <b>V2 unlocked</b>
          {license.edition ? ` · ${license.edition}` : ""}
          {license.cohort ? ` · ${license.cohort} cohort` : ""}
          {license.keyHint ? ` · key …${license.keyHint}` : ""}
          {license.unlockedAt ? ` · since ${new Date(license.unlockedAt).toLocaleDateString()}` : ""}
          {license.updatesUntil
            ? ` · updates ${license.updatesEligible ? "included until" : "window ended"} ${new Date(`${license.updatesUntil}T00:00:00`).toLocaleDateString()} — the unlock itself never expires`
            : ""}
        </p>
      ) : (
        <>
          <p className="license-off">
            <b>V2 is locked.</b> The 0.7.x features are all free and stay that way. V2 — talking
            with Roboto, Scout research, Council Mode, Scores — is a one-time ${license.price}.
          </p>
          <p className="license-steps">
            1. <a href={license.payLink} target="_blank" rel="noreferrer">Pay ${license.price} at PayPal</a>
            {" "}2. Kevin emails your license key. 3. Paste it here:
          </p>
          <div className="license-row">
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="Paste your license key"
              aria-label="License key"
              autoComplete="off"
            />
            <button className="button" disabled={busy || !key.trim()} onClick={() => void unlock()}>
              {busy ? "Checking…" : "Unlock V2"}
            </button>
          </div>
          {message && <p className="license-message">{message}</p>}
        </>
      )}
      {license.unlocked && message && <p className="license-message">{message}</p>}
    </section>
  );
}
