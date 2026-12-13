// Sentences more than one screen says, worded once.
import { duration, when } from "./format";

/**
 * How the limits change, from the deployment's Settings apply delay. This
 * deployment's delay is 0, so the page never calls the change "timelocked".
 */
/**
 * True when the Settings authority key is also the agent's key and changes
 * apply at once, as on the preprod demo (the fee recipient is that key too).
 */
export const oneKey = (authKeyHash: string | undefined, agent: string | undefined, applyDelay: number | undefined) =>
  !!authKeyHash && authKeyHash === agent && applyDelay === 0;

export const ONE_KEY_NOTE =
  "On this preprod demo one test key is the agent, the operator and the fee recipient, and rule changes apply at once. The script still enforces every limit on every trade; separating the keys and adding a real wait come before mainnet.";

export function changeRule(applyDelay: number | undefined, what = "them"): string {
  const first = `The operator can change ${what} only by publishing a proposal on chain first`;
  if (applyDelay === undefined) return `${first}.`;
  return applyDelay === 0 ? `${first}; on this deployment the wait before it applies is zero, so a change can apply at once.` : `${first}; it applies after a wait of ${duration(applyDelay)}.`;
}

/** The agent's state, from the decision log: nothing on the page can see it run, and on this demo it does not. */
export const agentIdle = (last: number | null) =>
  last === null ? "The agent is not running now." : `The agent is not running now; its last decision was on ${when(last)}.`;

/** Where tUSD comes from, said plainly: the team holds its minting key and there is no faucet. */
export const TUSD_SOURCE =
  "tUSD is this vault's preprod test token, and the team holds the key that mints it, so on this demo tUSD comes from the operator; no public faucet gives it. To try a deposit, ask the team for test tUSD.";
