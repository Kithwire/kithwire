import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionState } from "@kithwire/chat-core";
import { ConnectionStatusBanner } from "../components/indicators/ConnectionStatusBanner";
import { LocalizationProvider } from "../localization/provider";
import { flatStyle, hostNodes, isHost, visibleTexts } from "./helpers/queries";
import { StandardThemes } from "../theme/standard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const strings = {
  CONNECTION_CONNECTING: "Connexion en cours",
  CONNECTION_RECONNECTING: "Reconnexion en cours",
  CONNECTION_DISCONNECTED: "Déconnecté",
  CONNECTION_UNAUTHORIZED: "Session terminée. Connectez-vous à nouveau.",
};

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
});

function render(state: ConnectionState) {
  act(() => {
    view = create(
      <LocalizationProvider strings={strings}>
        <ConnectionStatusBanner state={state} />
      </LocalizationProvider>,
    );
  });
  return view!;
}

describe("localized connection status banner", () => {
  it.each([
    ["connecting", strings.CONNECTION_CONNECTING],
    ["reconnecting", strings.CONNECTION_RECONNECTING],
    ["disconnected", strings.CONNECTION_DISCONNECTED],
    ["unauthorized", strings.CONNECTION_UNAUTHORIZED],
  ] satisfies [ConnectionState, string][])(
    "shows the host's %s label",
    (state, label) => {
      const banner = render(state);
      expect(visibleTexts(banner.root)).toEqual([label]);
    },
  );

  it.each([
    ["connecting", "textMuted"],
    ["reconnecting", "warning"],
    ["disconnected", "warning"],
    ["unauthorized", "error"],
  ] satisfies [ConnectionState, "textMuted" | "warning" | "error"][])(
    "draws the %s label in the %s role",
    (state, role) => {
      const banner = render(state);
      const text = hostNodes(banner.root).find((n) => isHost(n, "Text"));
      expect(flatStyle(text?.props["style"])).toMatchObject({
        color: StandardThemes.light.palette[role],
      });
    },
  );

  it("hides the banner when connected", () => {
    expect(render("connected").toJSON()).toBeNull();
  });

  it("provides an English session-ended label when the host has no override", () => {
    act(() => {
      view = create(<ConnectionStatusBanner state="unauthorized" />);
    });
    expect(visibleTexts(view!.root)).toEqual(["Session ended. Sign in again."]);
  });

  it("updates the terminal banner when the host changes its string set", () => {
    const banner = render("unauthorized");
    act(() => {
      banner.update(
        <LocalizationProvider
          strings={{ CONNECTION_UNAUTHORIZED: "Please authenticate again" }}
        >
          <ConnectionStatusBanner state="unauthorized" />
        </LocalizationProvider>,
      );
    });
    expect(visibleTexts(banner.root)).toEqual(["Please authenticate again"]);
  });
});
