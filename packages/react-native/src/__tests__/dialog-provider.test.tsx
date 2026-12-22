import React, { act } from "react";
import { Text } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import { DialogProvider, useDialog } from "../providers/DialogProvider";
import { visibleTexts } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let dialog: ReturnType<typeof useDialog> | undefined;
function Probe() {
  dialog = useDialog();
  return null;
}

describe("useDialog", () => {
  it("shows and hides content inside a DialogProvider", () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <DialogProvider>
          <Probe />
        </DialogProvider>,
      );
    });
    act(() => dialog?.showDialog(<Text>Are you sure?</Text>));
    expect(visibleTexts(tree.root)).toEqual(["Are you sure?"]);
    act(() => dialog?.hideDialog());
    expect(visibleTexts(tree.root)).toEqual([]);
  });

  it("refuses to run outside a DialogProvider instead of doing nothing", () => {
    expect(() => act(() => create(<Probe />))).toThrow(
      "useDialog must be used within DialogProvider",
    );
  });
});
