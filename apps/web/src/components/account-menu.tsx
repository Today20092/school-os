import type { Person } from "@workspace/contract"
import { useNavigate } from "@tanstack/react-router"
import { ChevronsUpDownIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Avatar, AvatarFallback } from "@workspace/ui/components/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"

import { setViewerId } from "@/lib/api"
import { initials, personName } from "@/lib/format"
import { roleLabel } from "@/lib/roles"
import { useViewers } from "@/modules/hooks"

/** Who is signed in. In development it also switches between fake people ("view as"). */
export function AccountMenu({ person }: { person: Person }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const viewers = useViewers().data ?? []
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2 rounded-lg p-2 text-start text-sm outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
        <Avatar className="size-8">
          <AvatarFallback>{initials(person)}</AvatarFallback>
        </Avatar>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{personName(person)}</span>
          <span className="truncate text-xs text-muted-foreground">
            {roleLabel(person)}
          </span>
        </span>
        <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("account.viewAs")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={person.id}
            onValueChange={(id) => {
              setViewerId(id)
              void navigate({ to: "/" })
            }}
          >
            {viewers.map((v) => (
              <DropdownMenuRadioItem key={v.id} value={v.id}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{personName(v)}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {roleLabel(v)}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
