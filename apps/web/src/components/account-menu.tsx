import type { Person } from "@school-os/contract";
import { useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDownIcon, LogOutIcon, MoonIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSidebar } from "@school-os/ui/components/sidebar";
import { toast } from "@school-os/ui/components/toast";
import { Avatar, AvatarFallback } from "@school-os/ui/components/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@school-os/ui/components/dropdown-menu";

import { initials, personName } from "@school-os/ui/lib/format";
import { roleLabel } from "../lib/roles.ts";
import { useSetViewer, useViewers } from "../core/hooks.ts";
import { signOut } from "../lib/device.ts";

/** On a phone this menu is in a sheet, which closes so the page it opens is in view. */
function QuietHoursItem() {
  const { t } = useTranslation();
  const { setOpenMobile } = useSidebar();
  return (
    <DropdownMenuItem render={<Link to="/quiet-hours" />} onClick={() => setOpenMobile(false)}>
      <MoonIcon aria-hidden />
      {t("quietHours.title")}
    </DropdownMenuItem>
  );
}

/** Who is signed in. In development it also switches between fake people ("view as"). */
export function AccountMenu({ person }: { person: Person }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const viewers = useViewers().data ?? [];
  const setViewerId = useSetViewer();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Switching suspends the whole shell, so switch only once the menu has closed: unmounting it
  // while open left its outside-press guard behind, which swallowed the next click (issue 321).
  const switchTo = useRef<string | undefined>(undefined);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        const id = switchTo.current;
        if (isOpen || !id) return;
        switchTo.current = undefined;
        setViewerId(id);
        void navigate({ to: "/" });
      }}
    >
      <DropdownMenuTrigger className="flex w-full items-center gap-2 rounded-lg p-2 text-start text-sm outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
        <Avatar className="size-8">
          <AvatarFallback>{initials(person)}</AvatarFallback>
        </Avatar>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{personName(person)}</span>
          <span className="truncate text-xs text-muted-foreground">{roleLabel(person)}</span>
        </span>
        <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-64">
        {viewers.length > 0 && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("account.viewAs")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={person.id}
                onValueChange={(id) => {
                  switchTo.current = id;
                  setOpen(false);
                }}
              >
                {viewers.map((v) => (
                  <DropdownMenuRadioItem key={v.id} value={v.id}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{personName(v)}</span>
                      <span className="truncate text-xs text-muted-foreground">{roleLabel(v)}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {/* Someone with no role yet has no pages to open (issue 284). */}
        {person.roles.length > 0 && <QuietHoursItem />}
        {/* The demo has no sign-in page to go to; its bar switches people (apps/demo). */}
        {!import.meta.env.VITE_DEMO && (
          <DropdownMenuItem
            onClick={() =>
              void signOut(queryClient).then(
                (done) =>
                  done ||
                  toast.add({
                    title: t("account.signOutFailedTitle"),
                    description: t("account.signOutFailed"),
                    type: "error",
                    duration: Infinity,
                  }),
              )
            }
          >
            <LogOutIcon aria-hidden />
            {t("account.signOut")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
