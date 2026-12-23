# Push notifications

Kithwire can send a push notification to each User who is offline when a new Message arrives. It sends through your Firebase project, with Firebase Cloud Messaging (FCM). FCM delivers to Android and web devices, and to iOS devices through your APNs key. Each Application has its own Firebase credentials.

To send pushes from your own server instead, use the [`message.new` webhook](webhooks.md#push-from-your-own-server).

## Set up Firebase

You need the `push.manage` permission, which every Manager has.

1. In the [Firebase console](https://console.firebase.google.com/), open the project that your app is built with. The app and the credentials must use the same project.
2. For iOS, open **Project settings → Cloud Messaging** and upload your APNs authentication key.
3. Open **Project settings → Service accounts** and select **Generate new private key**. Save the JSON file. This file is not `google-services.json`.
4. In the Kithwire Console, open Application → **Push notifications**. Choose the JSON file, then select **Save credentials**.
5. Sign in to your app, allow notifications, and register the device (see [Register a device](#register-a-device)).
6. In the Console, enter the User ID under **Send a test notification**. The Console shows the answer from Firebase for each device.

The gateway encrypts the private key and never shows it again. It connects only to `oauth2.googleapis.com` and `fcm.googleapis.com`, so allow outbound HTTPS to these hosts.

**Message text.** By default, a notification says only "New message". To show Message text and names, turn on **Show Message text and names in notifications**. This also needs the `messages.read` permission, because the text goes through Google and Apple and appears on lock screens.

## Register a device

Send the FCM registration token to Kithwire after each sign-in, and each time Firebase replaces the token. Before you sign the User out, unregister the token.

**Android**

```kotlin
val token = FirebaseMessaging.getInstance().token.await()
client.registerPushDevice(token)

// On sign-out, while the session still works:
client.unregisterPushDevice(token)
```

**iOS**

```swift
// The FCM token, not the APNs token.
let token = try await Messaging.messaging().token()
try await client.registerPushDevice(token: token)

// On sign-out, while the session still works:
try await client.unregisterPushDevice(token: token)
```

**React Native and web**

```ts
await client.registerPushDevice({ token, platform: "ios" }); // or "android", "web"

// On sign-out, while the session still works:
await client.unregisterPushDevice(token);
```

- A token belongs to one User. If another User registers the same token, the first User loses it.
- A User can have 20 devices. A new device replaces the one that registered longest ago.
- A device stays registered when its session expires. If you revoke the session or disable the User, pushes to the device stop.
- If Firebase reports that the app was removed, Kithwire forgets the device.

## Disconnect in the background

Kithwire sends a push only if the User has no open connection. An app in the background can keep its connection open for some time, and the User then gets no push. Thus your app must disconnect when it goes to the background, and connect again when it returns.

**Android**

```kotlin
ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStart(owner: LifecycleOwner) {
        appScope.launch { client.connect(signedInUserId) }
    }
    override fun onStop(owner: LifecycleOwner) {
        appScope.launch { client.disconnect() }
    }
})
```

**iOS**

```swift
func sceneWillEnterForeground(_ scene: UIScene) {
    Task { try await client.connect(userId: signedInUserId) }
}
func sceneDidEnterBackground(_ scene: UIScene) {
    client.disconnect()
}
```

**React Native**

```ts
AppState.addEventListener("change", (state) => {
  if (state === "active") void client.connect(signedInUserId);
  if (state === "background") void client.disconnect();
});
```

A disconnect fails each send that the gateway has not acknowledged. The User can send such a message again.

## Show and open a notification

Every push carries one data key, `kithwire`, which holds a JSON string:

```json
{
  "type": "message.new",
  "application_id": "support",
  "user_id": "user_123",
  "channel_id": "6f1c0c7e-3f0e-4c1e-9f55-0f0f3a6d9a11",
  "message_id": 4182,
  "sender_id": "agent_7",
  "title": "Support",
  "body": "Alex: Your order is on its way"
}
```

The SDKs parse it. `KithwirePush.from(data)` (Android), `KithwirePush(userInfo:)` (iOS), and `parseKithwirePush(data)` (TypeScript) return nothing for a push from another sender, so you can pass every push to them. A test notification has the type `test` and no `channel_id`. Ignore a type that you do not know.

Make sure that `user_id` is the User who is signed in before you show or open a Message.

**Android** gets data only, at high priority. Your `FirebaseMessagingService` must show the notification:

```kotlin
override fun onMessageReceived(message: RemoteMessage) {
    val push = KithwirePush.from(message.data) ?: return
    if (push.userId != signedInUserId) return
    showNotification(push.title, push.body, push.channelId)
}
```

**iOS** shows the alert itself, and groups the alerts of one Channel. Read the push when the User taps it:

```swift
func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
) async {
    guard let push = KithwirePush(userInfo: response.notification.request.content.userInfo),
          push.userId == signedInUserId, let channelId = push.channelId
    else { return }
    openChannel(channelId)
}
```

**Web:** the Firebase service worker shows the notification.

### Text of a notification

- The title is `name` or `title` from the Channel metadata, or else the name of the sender. If the Channel has a name, the body starts with the name of the sender.
- The body is the Message text, up to 200 characters. For an Agent, Kithwire removes the Markdown syntax. For a file, it is the file name.
- If message text is off, the title is "New message" and the body is empty.

## Who gets a push

A User gets a push for a Message if all of these are true:

- The User can read the Channel, is not the sender, and has not read the Message.
- The User has no open connection to the gateway that sends the push.
- `metadata.visible_to` is absent or includes the User.

To send a Message without a push, set `push` to `false` in its metadata. Streams never cause a push. If you run more than one gateway, a User who is connected to another gateway can also get a push.

## Delivery

- **At least once:** The gateway stores each push in Postgres before it sends it. A restart does not lose a push, but in rare cases a device gets it twice.
- **Retries:** The gateway tries a push up to 6 times in ~5 minutes, and obeys `Retry-After`. It drops a push that is more than 1 hour old.
- **Errors:** The Console shows the last error of the Application.

| Error | Meaning |
|---|---|
| `credentials_refused` | Google refused the service account. The key is deleted, or the account cannot send for its project |
| `credentials_unavailable` | The session signing key that encrypted the private key is not configured. Restore the key, or save the credentials again |
| `sender_mismatch` | The app uses another Firebase project than the credentials |
| `unregistered` | The app was removed from the device. The device is now forgotten |
| `rejected` | Firebase refused the notification |
| `throttled` / `unavailable` | Firebase limits the rate, or is not available |
| `connection_failed` / `timeout` | The gateway cannot connect to Google, or Google did not answer in 10 s |

## Admin API

All routes need `push.manage`. To change a configuration that shows Message text, you also need `messages.read`. Without it, you can still turn push off, hide the text, or delete the credentials. In TypeScript, use [`kithwire.push`](server-sdk.md#8-push-notifications).

| Route | Action |
|---|---|
| `GET /admin/v1/applications/:app/push` | Read the configuration, without the private key, and the number of devices |
| `PUT /admin/v1/applications/:app/push` | Save `service_account` (the text of the JSON file), `enabled`, or `include_content` |
| `DELETE /admin/v1/applications/:app/push` | Delete the credentials. Devices stay registered |
| `POST /admin/v1/applications/:app/push/test` | Send a test notification to each device of `user_id` |

## Metrics and key rotation

| Metric | Meaning |
|---|---|
| `kithwire_pushes_total{outcome}` | Attempts by outcome: `sent`, `failed` (a retry follows), `dead`, `unregistered`, or `expired` |
| `kithwire_push_deliveries_pending` | Pushes that wait to be sent |
| `kithwire_push_latency_seconds` | Time from the Message to the answer from Firebase |
| `kithwire_push_credentials_unrotated` | Applications whose private key is encrypted under a session signing key that is not active |

`SESSION_SIGNING_KEYS` also encrypts the Firebase private keys. Before you retire a signing key, do the steps in [Webhook secrets](webhooks.md#webhook-secrets). They cover both.
