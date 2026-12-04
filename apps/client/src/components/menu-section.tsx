// A second menu level that fits the screen: a side flyout on wide screens,
// an accordion inside the same panel on phones (a flyout beside a full-width
// menu would leave the screen). Wrap the menu's content in <MenuAccordion> so
// only one section is open at a time.
import { ChevronRight } from "lucide-react";
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** Whether a CSS media query matches; follows changes (rotation, resizing). */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** True on phone-width screens (below Tailwind's `sm`). */
export function useIsPhone(): boolean {
  return useMedia("(width < 40rem)");
}

const Accordion = createContext<{ open: string | null; setOpen: (id: string | null) => void } | null>(null);

/** One open section at a time among the MenuSections inside. */
export function MenuAccordion({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  return <Accordion value={{ open, setOpen }}>{children}</Accordion>;
}

export function MenuSection(props: {
  /** Unique within the menu. */
  id: string;
  /** Icon and label of the section's item. */
  label: ReactNode;
  children: ReactNode;
  /** Width of the flyout on wide screens. */
  contentClassName?: string;
  "data-testid"?: string;
}) {
  const phone = useIsPhone();
  const group = useContext(Accordion);
  const [ownOpen, setOwnOpen] = useState(false);
  if (!phone) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger data-testid={props["data-testid"]}>{props.label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={props.contentClassName}>{props.children}</DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  const open = group ? group.open === props.id : ownOpen;
  const toggle = () => (group ? group.setOpen(open ? null : props.id) : setOwnOpen(!open));
  return (
    <>
      <DropdownMenuItem
        // Opening a section keeps the menu open.
        onSelect={(e) => {
          e.preventDefault();
          toggle();
        }}
        aria-expanded={open}
        data-testid={props["data-testid"]}
        className={cn(open && "bg-accent/60")}
      >
        {props.label}
        <ChevronRight className={cn("ml-auto size-4 transition-transform", open && "rotate-90")} />
      </DropdownMenuItem>
      {open && (
        <DropdownMenuGroup className="mb-1 ml-3 border-l pl-1" data-section={props.id}>
          {props.children}
        </DropdownMenuGroup>
      )}
    </>
  );
}
