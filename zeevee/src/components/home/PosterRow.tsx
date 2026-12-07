import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * One home-page row: a heading and a horizontally scrolling strip of
 * posters, with page-left / page-right buttons when it overflows.
 */
export function PosterRow({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, children]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  return (
    <section className="group/row" aria-label={title}>
      <h2 className="px-5 sm:px-10 mb-3 flex items-baseline gap-2.5 text-lg font-semibold tracking-tight">
        {title}
        <span className="text-sm font-normal text-muted-foreground tabular-nums">{count}</span>
      </h2>
      <div className="relative">
        <div
          ref={scroller}
          onScroll={measure}
          className="flex gap-3 overflow-x-auto scroll-smooth snap-x snap-mandatory px-5 sm:px-10 pt-2.5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden scroll-px-5 sm:scroll-px-10"
        >
          {children}
        </div>
        {(["left", "right"] as const).map((side) => {
          const show = side === "left" ? canLeft : canRight;
          return (
            <button
              key={side}
              type="button"
              aria-label={side === "left" ? `Scroll ${title} left` : `Scroll ${title} right`}
              onClick={() => page(side === "left" ? -1 : 1)}
              tabIndex={show ? 0 : -1}
              className={cn(
                "absolute top-0 bottom-2 z-20 hidden sm:flex w-10 items-center justify-center",
                "bg-background/70 backdrop-blur-sm text-foreground transition-opacity",
                "opacity-0 focus-visible:opacity-100",
                show ? "group-hover/row:opacity-100" : "pointer-events-none",
                side === "left" ? "left-0" : "right-0",
              )}
            >
              {side === "left" ? <ChevronLeft className="h-6 w-6" /> : <ChevronRight className="h-6 w-6" />}
            </button>
          );
        })}
      </div>
    </section>
  );
}
