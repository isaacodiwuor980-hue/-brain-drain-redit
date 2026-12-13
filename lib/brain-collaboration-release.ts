/**
 * Cloud Brain snapshots and expert collaboration require both the grant API
 * and the proposal/review API. Loading and partial service availability must
 * fail closed; device-local Brain editing remains independent.
 */
export function isBrainCollaborationAvailable(
  grantServiceReady: boolean,
  changeRequestServiceReady: boolean,
  loading: boolean,
): boolean {
  return !loading && grantServiceReady && changeRequestServiceReady;
}
