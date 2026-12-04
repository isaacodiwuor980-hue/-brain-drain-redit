import { env } from "./env";

/** Client hint only. The API independently enforces both deployment and DB gates. */
export function weightedPostVotingAvailable(): boolean {
  return env.apiEnabled && env.features.weightedVoting;
}
