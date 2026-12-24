// Only the transport can prove it never dispatched, or received accepted:false.
// An ordinary exception (including timeout or connection loss) proves neither.
export class RecoveryRefused extends Error {}
