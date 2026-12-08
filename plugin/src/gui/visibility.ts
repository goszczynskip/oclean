// A cached, hidden timeline or scrolling takes a block off screen while it stays mounted.
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { size } from "./ui/tokens.ts";

const pageNow = () => typeof document === "undefined" || document.visibilityState === "visible";

const [page, setPage] = createSignal(pageNow());
let listening = false;

// The window's page is shown. Reactive.
export const pageShown: Accessor<boolean> = () => {
  if (!listening && typeof document !== "undefined") {
    listening = true;
    document.addEventListener("visibilitychange", () => setPage(pageNow()));
  }
  return page();
};

// Blocks a little off screen count as on it, so scrolling to one finds it
// loaded.
const MARGIN = size.nearScreen;

// An element on screen in a shown page: `observe` is its ref. Without an
// IntersectionObserver the element counts as on screen while the page shows.
export const createInView = () => {
  const [inView, setInView] = createSignal(false);
  let observer: IntersectionObserver | undefined;
  const observe = (element: Element) => {
    observer?.disconnect();
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last !== undefined) setInView(last.isIntersecting);
      },
      { rootMargin: MARGIN },
    );
    observer.observe(element);
  };
  onCleanup(() => observer?.disconnect());
  return { observe, visible: () => inView() && pageShown() };
};
