// The frame of an editor (parcel, offer, …): a side panel or a centred window
// with a scrolling body, its buttons in the header or the footer. Which one is
// an interface preference (settings/prefs.tsx), so every editor behaves alike.
import type { ReactNode } from "react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { usePrefs } from "@/settings/prefs";

const WIDTH = {
  md: { sheet: "sm:max-w-md", dialog: "sm:max-w-xl" },
  lg: { sheet: "sm:max-w-3xl", dialog: "sm:max-w-4xl" },
  xl: { sheet: "sm:max-w-[min(1500px,96vw)]", dialog: "sm:max-w-[min(1500px,94vw)]" },
} as const;

export function EditorPanel(props: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  descriptionClassName?: string;
  /** Buttons (Cancel, Save, …): placed in the header or the footer. */
  actions?: ReactNode;
  /** A message shown next to the buttons, e.g. a save error. */
  status?: ReactNode;
  size?: keyof typeof WIDTH;
  /** Classes of the body; it scrolls unless it manages its own scrolling. */
  bodyClassName?: string;
  testId?: string;
  /** Take the full height as a window too (for bodies that lay out their own scrolling areas). */
  tall?: boolean;
  children: ReactNode;
}) {
  const { prefs } = usePrefs();
  const size = WIDTH[props.size ?? "lg"];
  const inHeader = prefs.actions === "header";
  const dialog = prefs.editor === "dialog";

  const Header = dialog ? DialogHeader : SheetHeader;
  const Title = dialog ? DialogTitle : SheetTitle;
  const Description = dialog ? DialogDescription : SheetDescription;

  const header = (
    <Header className={cn("flex-row items-start gap-3 border-b px-6 py-4 text-left", inHeader && "pr-14")}>
      <div className="min-w-0 flex-1 space-y-1.5">
        <Title>{props.title}</Title>
        <Description className={cn(props.descriptionClassName, !props.description && "sr-only")}>{props.description || props.title}</Description>
      </div>
      {inHeader && props.actions && <div className="flex shrink-0 items-center gap-2">{props.actions}</div>}
    </Header>
  );
  const status = props.status ? <div className="border-t px-6 py-2 text-sm text-destructive">{props.status}</div> : null;
  const footer =
    !inHeader && props.actions ? (
      <div className="flex flex-row items-center justify-end gap-2 border-t px-6 py-3">
        {props.status && <div className="mr-auto text-sm text-destructive">{props.status}</div>}
        {props.actions}
      </div>
    ) : (
      status
    );
  const body = <div className={cn("min-h-0 flex-1 overflow-y-auto", props.bodyClassName)}>{props.children}</div>;

  if (dialog) {
    return (
      <Dialog open={props.open} onOpenChange={(o) => !o && props.onClose()}>
        <DialogContent className={cn("flex max-h-[92vh] flex-col gap-0 overflow-hidden p-0", props.tall && "h-[92vh]", size.dialog)} data-testid={props.testId} data-mode="dialog">
          {header}
          {body}
          {footer}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet open={props.open} onOpenChange={(o) => !o && props.onClose()}>
      <SheetContent className={cn("flex w-full flex-col gap-0 p-0", size.sheet)} data-testid={props.testId} data-mode="sheet">
        {header}
        {body}
        {footer}
      </SheetContent>
    </Sheet>
  );
}
