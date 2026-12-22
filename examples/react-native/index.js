/**
 * @format
 */

// Polyfills crypto.getRandomValues() for uuid.v4() — must run before any
// import that reaches into @kithwire/chat-react-native, which mints client
// message IDs on send.
import "react-native-get-random-values";

import { AppRegistry } from "react-native";
import { App } from "./App";
import { name as appName } from "./app.json";

AppRegistry.registerComponent(appName, () => App);
