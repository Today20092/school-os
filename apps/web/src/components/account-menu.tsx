import type { Person } from "@school-os/contract";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDownIcon, LogOutIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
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

/** Who is signed in. In development it also switches between fake people ("view as"). */
export function AccountMenu({ person }: { person: Person }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const viewers = useViewers().data ?? [];
  const setViewerId = useSetViewer();
  const queryClient = useQueryClient();
  return (
    <DropdownMenu>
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
                  setViewerId(id);
                  void navigate({ to: "/" });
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
        <DropdownMenuItem onClick={() => void signOut(queryClient)}>
          <LogOutIcon aria-hidden />
          {t("account.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
