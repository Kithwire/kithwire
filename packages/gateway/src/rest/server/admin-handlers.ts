import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { RestApi } from "../api/api";
import { adminChannelHandlers } from "./admin-channel-handlers";
import { adminUserHandlers } from "./admin-user-handlers";

export const AdminHandlers = HttpApiBuilder.group(
  RestApi,
  "admin",
  (handlers) =>
    Effect.map(
      Effect.all([adminUserHandlers, adminChannelHandlers]),
      ([users, channels]) => handlers.handleAll({ ...users, ...channels }),
    ),
);
