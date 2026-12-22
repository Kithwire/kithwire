/** The current time as an ISO string; injected so collections stay deterministic under test. */
export type Clock = () => string;

/** The one place collections read the wall clock. */
export const systemClock: Clock = () => new Date().toISOString();
