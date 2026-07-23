/**
 * aft — state guards + checkpoint helpers (trust / destroy safety)
 */
import type { AftState } from "./config.js";
import { loadState, saveState } from "./config.js";
import { isProductionEnv } from "./environments.js";

/** Refuse destroy/rollback when credentials don't match the deploy account. */
export function assertStateAccount(
  state: AftState,
  currentAccountId: string,
): void {
  if (!state.accountId) return; // legacy state — allow once
  if (state.accountId === currentAccountId) return;
  throw new Error(
    `This project was deployed to AWS account ${state.accountId}, but current credentials are ${currentAccountId}.\n` +
      `Use the same --profile (or AWS_PROFILE) that deployed it.`,
  );
}

/**
 * Block static↔SSR switch that would orphan the other stack.
 * Call before creating resources for `nextMode`.
 */
export function assertModeCompatible(
  state: AftState | null,
  nextMode: "static" | "ssr",
): void {
  if (!state) return;
  const hasAws = Boolean(state.bucket || state.distributionId);
  if (!hasAws) return;
  const current = state.mode ?? (state.serverFunctionName ? "ssr" : "static");
  if (current === nextMode) return;
  throw new Error(
    `This project is currently ${current}. Switching to ${nextMode} would leave the old AWS stack behind.\n` +
      `Run \`aft destroy --yes\` first, then redeploy as ${nextMode}.`,
  );
}

/** Next.js SSR is production-only until env parity ships. */
export function assertSsrAllowsEnv(env: string): void {
  if (isProductionEnv(env)) return;
  throw new Error(
    `Named environments are static/SPA only. Use \`aft deploy\` (production) for Next.js SSR.`,
  );
}

/** Merge partial AWS ids into .aft/state.json so destroy can run after a failed deploy. */
export function checkpointState(
  partial: Partial<AftState> & { bucket: string; region: string },
  cwd?: string,
): AftState {
  const prev = loadState(cwd) ?? ({} as AftState);
  const next: AftState = {
    ...prev,
    ...partial,
    bucket: partial.bucket,
    region: partial.region,
  };
  saveState(next, cwd);
  return next;
}

export function destroyHintAfterPartialDeploy(): string {
  return "Partial deploy left AWS resources. Run `aft destroy --yes` to clean up, then retry.";
}
