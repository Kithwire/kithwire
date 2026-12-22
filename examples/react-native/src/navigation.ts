/**
 * Root navigation param types — shared between App.tsx and the screens
 * so the stack's route.params are strongly typed.
 */
export type RootStackParamList = {
  Channels: undefined;
  VisualReview: undefined;
  /** The conversation composed from the SDK's hooks. */
  Chat: {
    channelId: string;
    channelName: string;
  };
  /** The same conversation as one `<KithwireChannel>`. */
  ConnectedChat: {
    channelId: string;
  };
};
