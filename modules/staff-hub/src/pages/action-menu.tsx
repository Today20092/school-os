import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { EllipsisIcon } from "lucide-react";
import { Button } from "@school-os/ui/components/button";
import {
  createMenuController,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@school-os/ui/components/dropdown-menu";
import { cn } from "@school-os/ui/lib/utils";
import { touchSizes } from "./parts.tsx";

export function useActionMenu() {
  const [controller] = useState(() => createMenuController());
  const button = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const openAt = (anchor: { x: number; y: number } | HTMLElement, focus?: HTMLElement) => {
    if (controller.isOpen()) return;
    returnTo.current = focus ?? button.current;
    void controller.open({ anchor, focus: "first" });
  };
  return {
    controller,
    button,
    openAt,
    buttonPressed: () => {
      returnTo.current = button.current;
    },
    finalFocus: () => returnTo.current ?? button.current,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const selection = window.getSelection();
      if (
        event.defaultPrevented ||
        !(event.target instanceof Element) ||
        !event.currentTarget.contains(event.target) ||
        event.target.closest("a,input,textarea,select,video,audio,[contenteditable],[role=menu]") ||
        (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      openAt({ x: event.clientX, y: event.clientY });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (
        event.defaultPrevented ||
        !(event.target instanceof HTMLElement) ||
        !event.currentTarget.contains(event.target) ||
        (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      openAt(event.target, event.target);
    },
  };
}

export type MenuAction = false | null | undefined | { label: string; run: () => void };

export function MessageMenu({
  label,
  actions,
  menu,
  top,
  onOpenChange,
  describedBy,
}: {
  label: string;
  actions: MenuAction[];
  menu?: ReturnType<typeof useActionMenu> | undefined;
  top?: ReactNode;
  onOpenChange?: ((open: boolean) => void) | undefined;
  describedBy?: string | undefined;
}) {
  return (
    <DropdownMenu
      {...(menu && { controller: menu.controller })}
      {...(onOpenChange && { onOpenChange })}
      loop
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={menu?.button}
            size="icon"
            variant="ghost"
            className="[@media(hover:none)]:size-11"
            aria-label={label}
            aria-describedby={describedBy}
            title={label}
          />
        }
        onClick={menu?.buttonPressed}
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...(menu && { finalFocus: menu.finalFocus })}
        align={menu ? "start" : "end"}
        className={cn("w-60", touchSizes)}
      >
        {top}
        <DropdownMenuGroup>
          {actions.map(
            (item) =>
              item && (
                <DropdownMenuItem key={item.label} onSelect={item.run}>
                  {item.label}
                </DropdownMenuItem>
              ),
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
