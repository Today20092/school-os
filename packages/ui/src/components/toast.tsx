import * as React from "react";
import * as ToastPrimitive from "@ui-sdk/react/toast";
import { useTranslation } from "react-i18next";
import { cn } from "@school-os/ui/lib/utils";

import { Button } from "@school-os/ui/components/button";
import {
  XIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react";

// Callers use the Base UI style `toast.add({ title })`; keep it as an alias of `toast({ title })`.
const toast = Object.assign(ToastPrimitive.toast, { add: ToastPrimitive.toast });
const createToaster = ToastPrimitive.createToaster;

function ToastRegion({
  className,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.ToastRegion>) {
  return (
    <ToastPrimitive.ToastRegion
      className={cn(
        "pointer-events-none fixed inset-x-4 top-auto bottom-4 z-50 m-0 mx-auto w-auto max-w-sm overflow-visible border-0 bg-transparent p-0 outline-none sm:end-4 sm:start-auto sm:mx-0 sm:w-full",
        className,
      )}
      {...props}
    />
  );
}

function Toast({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Toast>) {
  return (
    <ToastPrimitive.Toast
      className={cn(
        "group/toast pointer-events-auto absolute end-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full origin-bottom rounded-2xl border bg-popover text-popover-foreground shadow-lg will-change-transform outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "data-[only-tells]:pointer-events-none",
        "[--gap:0.75rem] [--height:var(--toast-front-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset,0px)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-y,0px))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))]",
        "h-(--height) [transform:translateX(var(--toast-swipe-x,0px))_translateY(calc(var(--toast-swipe-y,0px)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms] data-swiping:transition-none",
        "after:absolute after:top-full after:start-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-x,0px))_translateY(var(--offset-y))]",
        "data-starting-style:[transform:translateY(150%)]",
        "[&[data-ending-style]:not([data-swipe-direction])]:[transform:translateY(150%)]",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-y,0px)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-x,0px)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-x,0px)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-y,0px)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-y,0px)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-x,0px)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-x,0px)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-y,0px)-150%))]",
        className,
      )}
      {...props}
    />
  );
}

function ToastContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="toast-content"
      className={cn(
        "flex h-full items-center gap-3 overflow-hidden p-4 transition-opacity duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] group-not-data-front/toast:opacity-0 group-data-expanded/toast:opacity-100",
        "large-text:flex-wrap",
        className,
      )}
      {...props}
    />
  );
}

function ToastTitle({
  className,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.ToastTitle>) {
  return <ToastPrimitive.ToastTitle className={cn("text-sm font-medium", className)} {...props} />;
}

function ToastDescription({
  className,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.ToastDescription>) {
  return (
    <ToastPrimitive.ToastDescription
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function ToastAction({
  className,
  render = <Button variant="outline" size="sm" />,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.ToastAction>) {
  return (
    <ToastPrimitive.ToastAction render={render} className={cn("shrink-0", className)} {...props} />
  );
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-sm" />,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.ToastClose>) {
  const { t } = useTranslation();
  return (
    <ToastPrimitive.ToastClose
      aria-label={t("toast.close")}
      render={render}
      className={cn(
        "relative shrink-0 text-muted-foreground large-text:ms-auto after:absolute after:-inset-2 after:content-[''] hover:text-foreground group-data-[only-tells]/toast:opacity-0 group-data-[only-tells]/toast:focus-visible:opacity-100",
        className,
      )}
      {...props}
    >
      {children ?? <XIcon aria-hidden="true" />}
    </ToastPrimitive.ToastClose>
  );
}

function ToastIcon({ type }: { type: string | undefined }) {
  let icon: React.ReactNode = null;

  if (type === "success") {
    icon = <CircleCheckIcon className="text-muted-foreground" aria-hidden="true" />;
  }

  if (type === "info") {
    icon = <InfoIcon aria-hidden="true" />;
  }

  if (type === "warning") {
    icon = <TriangleAlertIcon aria-hidden="true" />;
  }

  if (type === "error") {
    icon = <OctagonXIcon className="text-destructive" aria-hidden="true" />;
  }

  if (type === "loading") {
    icon = <Loader2Icon className="animate-spin" aria-hidden="true" />;
  }

  if (!icon) {
    return null;
  }

  return (
    <span
      data-slot="toast-icon"
      className="shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4"
    >
      {icon}
    </span>
  );
}

/**
 * A notice with no action lets the page receive the press. Its bounds still let us pause its
 * timer when someone moves over it to read, away from the page's own controls (issue 902).
 */
function hoverOnPurpose(region: HTMLElement) {
  // More than a hand's tremor, in CSS pixels.
  const onPurpose = 10;
  let at = { x: 0, y: 0 };
  let last: typeof at | undefined;
  let from: typeof at | undefined;
  let moved = false;
  let held = false;
  let watching: ReturnType<typeof setInterval> | undefined;

  const hold = (next: boolean) => {
    if (next === held) return;
    held = next;
    region.dispatchEvent(
      new PointerEvent(held ? "pointerenter" : "pointerleave", { pointerType: "mouse" }),
    );
  };
  const reset = () => {
    clearInterval(watching);
    watching = from = undefined;
    moved = false;
    hold(false);
  };
  const decide = (event?: PointerEvent) => {
    const target = document.elementFromPoint(at.x, at.y);
    const overInteractive = !!target && region.contains(target);
    const overNotice = Array.from(
      region.querySelectorAll("[data-only-tells]:not([data-ending-style])"),
    ).some((notice) => {
      const bounds = notice.getBoundingClientRect();
      return (
        at.x >= bounds.left && at.x < bounds.right && at.y >= bounds.top && at.y < bounds.bottom
      );
    });
    if (!overInteractive && !overNotice) {
      reset();
      return;
    }
    from ??= last;
    moved ||= from
      ? Math.hypot(at.x - from.x, at.y - from.y) > onPurpose
      : event?.type === "pointermove";
    const pageControl =
      !overInteractive &&
      target?.closest(
        'a[href], button, input, select, textarea, label, summary, [role="button"], [tabindex]:not([tabindex="-1"])',
      );
    hold(overInteractive || (moved && !pageControl));
    // Scrolling can change which control is under the message while the pointer stays still.
    watching ??= setInterval(decide, 250);
  };
  const track = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    at = { x: event.clientX, y: event.clientY };
    decide(event);
    if (event.type === "pointermove") last = at;
  };
  const leaveWindow = (event: PointerEvent) => {
    if (!event.relatedTarget && event.pointerType !== "touch") {
      reset();
      last = undefined;
    }
  };
  const intercept = (event: PointerEvent) => {
    if (event.isTrusted && event.target === region && event.pointerType !== "touch")
      event.stopPropagation();
  };

  document.addEventListener("pointerover", track, true);
  document.addEventListener("pointermove", track, true);
  document.addEventListener("pointerout", leaveWindow, true);
  document.addEventListener("pointerenter", intercept, true);
  document.addEventListener("pointerleave", intercept, true);
  return () => {
    reset();
    document.removeEventListener("pointerover", track, true);
    document.removeEventListener("pointermove", track, true);
    document.removeEventListener("pointerout", leaveWindow, true);
    document.removeEventListener("pointerenter", intercept, true);
    document.removeEventListener("pointerleave", intercept, true);
  };
}

/** An anchored notification uses real space above the bottom edge while a form is open. */
function attachToastRegion(region: HTMLElement) {
  const releaseHover = hoverOnPurpose(region);
  const property = "--form-toast-space";
  const buttons = () =>
    Array.from(
      document.querySelectorAll(
        '[role="dialog"][data-open] :is([data-slot="sheet-footer"], [data-slot="dialog-footer"])',
      ),
    );
  /** The buttons on screen, or that a new error just pushed off it. */
  const near = () =>
    buttons().filter((footer) => {
      const panel = footer.closest('[role="dialog"]');
      return (
        panel &&
        footer.getBoundingClientRect().top <
          panel.getBoundingClientRect().bottom + region.offsetHeight
      );
    });
  const show = (footers: Element[]) => {
    for (const footer of footers) footer.scrollIntoView({ block: "nearest" });
  };
  // A panel's own error can come after the notification, and again after each try.
  // Buttons already on screen are left alone: scrolling to sticky ones would move the form.
  const panels = new MutationObserver(() =>
    show(
      near().filter((footer) => {
        const panel = footer.closest('[role="dialog"]');
        return (
          panel && footer.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom + 1
        );
      }),
    ),
  );
  const observer = new ResizeObserver(() => {
    panels.disconnect();
    // The usual corner stack is absolute and leaves the region with no layout height.
    const height = region.offsetHeight;
    if (height) {
      // The form gets shorter: its buttons stay on screen, with the error above them.
      const shown = near();
      document.body.style.setProperty(property, `calc(${height}px + 2rem)`);
      show(shown);
      for (const footer of buttons()) {
        const panel = footer.closest('[role="dialog"]');
        if (panel) panels.observe(panel, { childList: true, subtree: true });
      }
    } else {
      document.body.style.removeProperty(property);
    }
  });
  observer.observe(region);
  return () => {
    observer.disconnect();
    panels.disconnect();
    document.body.style.removeProperty(property);
    releaseHover();
  };
}

function Toaster({
  children,
  ...props
}: Omit<React.ComponentProps<typeof ToastPrimitive.ToastRegion>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <>
      {children}
      <ToastRegion ref={attachToastRegion} {...props}>
        {(toastItem) => (
          <Toast
            data-only-tells={
              toastItem.action || toastItem.type === "error" || toastItem.duration === Infinity
                ? undefined
                : ""
            }
          >
            <ToastContent>
              <ToastIcon type={toastItem.type} />
              {/* Large text: the message gets a row of its own and scrolls if it must. */}
              <div className="flex min-w-0 flex-1 flex-col gap-1 large-text:order-last large-text:max-h-[max(3lh,calc(100dvh-10rem))] large-text:basis-full large-text:overflow-y-auto">
                <ToastTitle />
                <ToastDescription />
              </div>
              <ToastAction />
              <ToastClose />
            </ToastContent>
          </Toast>
        )}
      </ToastRegion>
    </>
  );
}

export {
  Toaster,
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
  toast,
};
