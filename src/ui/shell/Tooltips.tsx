// The app's tooltips (tooltip.ts says how they behave): one popup for the whole app, showing the `title` of the element
// under the pointer. While the pointer is on an element its title is held in `data-tip` and the title is left empty, so
// the browser's own tooltip does not show as well; it goes back when the pointer leaves. The title stays on the element
// because React owns it: a title the app sets meanwhile (a disabled reason that changed) is taken up the same way, and
// one the app takes away removes the attribute, which ends the tooltip and is not put back. The tooltip describes its
// element for assistive technology while it shows, beside any description the element has of its own.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { placeTooltip, splitTooltip, TooltipTimer } from "../tooltip";

const TIP_ID = "nuocad-tooltip";

/** The element whose tooltip the pointer is on: the nearest one with a title (or one whose title is held aside). */
export function tooltipTarget(el: Element | null): HTMLElement | SVGElement | null {
  const t = el?.closest("[title], [data-tip]");
  return t instanceof HTMLElement || t instanceof SVGElement ? t : null;
}

/** The element's tooltip text, its title held aside first (the title left empty); empty when it has none. A title the
 *  app set since is held instead, and a title the app removed ends the tooltip. A control with no other name (an icon
 *  button) keeps its title as its name meanwhile. */
export function takeTitle(el: Element): string {
  const title = el.getAttribute("title");
  if (title === null) {
    dropTip(el); // the app took the title away (React removed the attribute)
    return "";
  }
  if (title !== "") {
    el.setAttribute("data-tip", title);
    el.setAttribute("title", "");
    if ((!el.hasAttribute("aria-label") || el.hasAttribute("data-tip-label")) && !el.textContent?.trim()) {
      el.setAttribute("aria-label", title);
      el.setAttribute("data-tip-label", "");
    }
  }
  return el.getAttribute("data-tip") ?? "";
}

/** Puts the title back where the pointer left it, unless the app took it away meanwhile. */
export function restoreTitle(el: Element): void {
  const tip = el.getAttribute("data-tip");
  if (tip !== null && el.getAttribute("title") === "") el.setAttribute("title", tip);
  dropTip(el);
}

/** Ends the element's tooltip: the held title, the name it lent, and the description. */
function dropTip(el: Element): void {
  el.removeAttribute("data-tip");
  if (el.hasAttribute("data-tip-label")) {
    el.removeAttribute("aria-label");
    el.removeAttribute("data-tip-label");
  }
  describedByTip(el, false);
}

/** Adds the tooltip to the element's description, or takes it out, leaving the element's own description as it was. */
function describedByTip(el: Element, on: boolean): void {
  const old = el.getAttribute("aria-describedby");
  const ids = (old ?? "").split(/\s+/).filter((id) => id && id !== TIP_ID);
  if (on) ids.push(TIP_ID);
  const now = ids.join(" ");
  if (now === (old ?? "")) return;
  if (now) el.setAttribute("aria-describedby", now);
  else el.removeAttribute("aria-describedby");
}

export function Tooltips() {
  const [tip, setTip] = useState<{ text: string; anchor: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = new TooltipTimer<Element>();
    let wake: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setInterval> | undefined;
    const show = () => {
      const el = timer.hovered;
      const text = el && el.isConnected ? takeTitle(el) : "";
      if (!el || !timer.shown || !text) {
        if (el) describedByTip(el, false); // closed by a key, a press or the wheel with the pointer still on it
        setTip(null);
        return;
      }
      describedByTip(el, true);
      setTip((old) => {
        const anchor = el.getBoundingClientRect();
        return old && old.text === text && old.anchor.x === anchor.x && old.anchor.y === anchor.y ? old : { text, anchor };
      });
    };
    const schedule = () => {
      clearTimeout(wake);
      clearInterval(refresh);
      const wait = timer.wait(performance.now());
      if (wait !== null) wake = setTimeout(() => {
        timer.tick(performance.now());
        schedule();
      }, wait);
      // While it shows, the tooltip follows its element's title and closes with the element.
      if (timer.shown) refresh = setInterval(() => {
        if (!timer.hovered?.isConnected) timer.move(null, performance.now());
        show();
        if (!timer.shown) schedule();
      }, 200);
      show();
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      // NuoCAD's own elements only: an embedding page keeps its tooltips (mount.tsx).
      const found = tooltipTarget(e.target as Element | null);
      const target = found?.closest(".app") ? found : null;
      const before = timer.hovered;
      if (target) takeTitle(target);
      timer.move(target, performance.now());
      if (before && before !== target) restoreTitle(before);
      schedule();
    };
    const interrupt = () => {
      timer.interrupt(performance.now());
      schedule();
    };
    const leave = (e: PointerEvent) => {
      if (e.relatedTarget !== null) return; // within the page: the next pointerover says where
      const before = timer.hovered;
      timer.move(null, performance.now());
      if (before) restoreTitle(before);
      schedule();
    };
    addEventListener("pointermove", move, true);
    addEventListener("pointerover", move, true);
    addEventListener("pointerdown", interrupt, true);
    addEventListener("keydown", interrupt, true);
    addEventListener("wheel", interrupt, { capture: true, passive: true });
    document.addEventListener("pointerout", leave, true);
    return () => {
      clearTimeout(wake);
      clearInterval(refresh);
      if (timer.hovered) restoreTitle(timer.hovered);
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerover", move, true);
      removeEventListener("pointerdown", interrupt, true);
      removeEventListener("keydown", interrupt, true);
      removeEventListener("wheel", interrupt, true);
      document.removeEventListener("pointerout", leave, true);
    };
  }, []);

  // Placed once its size is known, before it paints.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!tip || !el) return setPos(null);
    const { width, height } = el.getBoundingClientRect();
    const a = tip.anchor;
    setPos(placeTooltip({ x: a.left, y: a.top, w: a.width, h: a.height }, width, height, innerWidth, innerHeight));
  }, [tip]);

  if (!tip) return null;
  const { tip: head, help } = splitTooltip(tip.text);
  return (
    <div ref={ref} id={TIP_ID} data-slot="tooltip-popup" role="tooltip" className={`tip ${help === null ? "" : "help"}`} style={pos ? { left: pos.x, top: pos.y } : { left: 0, top: 0, visibility: "hidden" }}>
      <div>{head}</div>
      {help !== null && <div className="weak">{help}</div>}
    </div>
  );
}
