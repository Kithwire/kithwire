import { Context, Effect, Layer, Option } from "effect";
import { IdentityRepository } from "../db/identities";

export interface UserProfile {
  readonly userId: string;
  readonly nickname: string;
  readonly profileUrl?: string;
}
export class UserProfiles extends Context.Service<
  UserProfiles,
  {
    getProfile(
      userId: string,
      applicationId: string,
    ): Effect.Effect<UserProfile>;
  }
>()("@kithwire/gateway/user-profile/UserProfiles") {
  static readonly layer = Layer.effect(
    UserProfiles,
    Effect.gen(function* () {
      const identities = yield* IdentityRepository;
      return UserProfiles.of({
        getProfile: Effect.fnUntraced(function* (
          userId: string,
          applicationId: string,
        ) {
          const user = yield* identities.user(applicationId, userId);
          if (Option.isNone(user))
            return yield* Effect.die(
              new Error("Missing Kithwire user profile"),
            );
          return {
            userId,
            nickname: user.value.nickname ?? userId,
            ...(user.value.profile_url
              ? { profileUrl: user.value.profile_url }
              : {}),
          };
        }),
      });
    }),
  );
}
