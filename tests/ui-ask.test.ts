// @vitest-environment happy-dom
// The page's own question for a line of text (src/ui/ask.ts, dialogs/AskWindow.tsx): the default FileIO's ask, which
// removing a requirement that is not met uses to ask why. The desktop edition has no prompt() (Electron does not offer
// it), so the question is a window of the page's own in both editions.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { answerAsk, askInPage, useAsk } from "../src/ui/ask.js";
import { AskWindow } from "../src/ui/dialogs/AskWindow.js";
import { askUser, setFileIO } from "../src/ui/file.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
function type(input: HTMLInputElement, text: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(() => {
  answerAsk(null);
  setFileIO(null);
  document.body.innerHTML = "";
});

describe("the page's question for a line of text", () => {
  // Value: protects=the desktop app can ask why an unmet requirement is removed: the default FileIO asks in the page's
  // window, OK answers the line typed and Cancel answers null; a second question cancels the first rather than leaving
  // it waiting for ever; fails_when=askUser calls prompt() (Electron has none, so the removal never happens), or a
  // replaced question never settles; why_new=final review of the desktop edition (Codex); seam=askUser with the
  // default FileIO, AskWindow rendered; no_claim=where the window docks.
  it("asks in its own window: OK answers the line, Cancel and a newer question answer null", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(AskWindow)));
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    let answer: Promise<string | null> = Promise.resolve(null);
    act(() => void (answer = askUser("Say why.")));
    expect(host.textContent).toContain("Say why.");
    type(host.querySelector<HTMLInputElement>('input[aria-label="Say why."]')!, "the pin moves");
    act(() => button(host, "OK").click());
    expect(await answer).toBe("the pin moves");
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    act(() => void (answer = askUser("Again?")));
    act(() => button(host, "Cancel").click());
    expect(await answer).toBeNull();

    let first: Promise<string | null> = Promise.resolve("");
    act(() => void (first = askInPage("First?")));
    act(() => void askInPage("Second?"));
    expect(await first).toBeNull();
    expect(useAsk.getState().question?.text).toBe("Second?");
    act(() => root.unmount());
  });
});
