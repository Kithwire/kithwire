// A notified revocation: one session, or every session of one user.
export interface Revocation {
  readonly sid?: string;
  readonly app?: string;
  readonly user_id?: string;
}
