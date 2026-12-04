// Full-size photo gallery. Anything that shows photos (the parcel form, the
// table's photo column, the offer editor) calls openGallery(photos, index);
// one <PhotoGalleryHost /> in the app shows them. Previous/next with the
// buttons, the arrow keys or a swipe; thumbnails below jump to a photo.
// A photo this device does not keep is fetched from the sync server.
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useApp } from "@/app/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Thumb } from "@/forms/renderers";
import { cn } from "@/lib/utils";

export interface GalleryPhoto {
  sha256: string;
  mime?: string;
  caption?: string | null;
}

const EVENT = "platlot:gallery";

export function openGallery(photos: GalleryPhoto[], index = 0): void {
  if (!photos.length) return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { photos, index } }));
}

function FullPhoto({ photo, onState }: { photo: GalleryPhoto; onState: (url: string | null) => void }) {
  const { blobs } = useApp();
  const { t } = useTranslation();
  const [state, setState] = useState<{ url: string | null; missing: boolean }>({ url: null, missing: false });
  useEffect(() => {
    let objectUrl: string | null = null;
    let live = true;
    setState({ url: null, missing: false });
    onState(null);
    void blobs.get(photo.sha256).then((b) => {
      if (!live) return;
      if (b) objectUrl = URL.createObjectURL(b);
      setState({ url: objectUrl, missing: !b });
      onState(objectUrl);
    });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // onState is the parent's state setter: stable.
  }, [blobs, photo.sha256, onState]);
  if (state.url) {
    return <img src={state.url} alt={photo.caption ?? ""} className="max-h-full max-w-full rounded-md object-contain select-none" draggable={false} data-testid="photo-full" />;
  }
  return (
    <div className="flex aspect-[4/3] w-full max-w-3xl items-center justify-center rounded-md bg-white/10 p-6 text-center text-sm text-white/80">
      {state.missing ? t("photos.not_here") : <span className="size-8 animate-spin rounded-full border-2 border-current border-t-transparent" />}
    </div>
  );
}

export function PhotoGalleryHost() {
  const { t } = useTranslation();
  const [photos, setPhotos] = useState<GalleryPhoto[]>([]);
  const [index, setIndex] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const touch = useRef<number | null>(null);
  const open = photos.length > 0;
  const n = photos.length;
  const photo = photos[Math.min(index, n - 1)];
  const go = (d: number) => setIndex((i) => (i + d + n) % n);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const { photos: list, index: i } = (e as CustomEvent<{ photos: GalleryPhoto[]; index: number }>).detail;
      setPhotos(list);
      setIndex(Math.max(0, Math.min(i, list.length - 1)));
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && setPhotos([])}>
      <DialogContent
        className="flex h-[94vh] max-w-[98vw] flex-col gap-2 border-0 bg-neutral-950/95 p-3 text-white sm:max-w-[98vw] [&>button]:text-white"
        onKeyDown={(e) => {
          if (n < 2) return;
          if (e.key === "ArrowRight") go(1);
          else if (e.key === "ArrowLeft") go(-1);
          else return;
          e.preventDefault();
        }}
        data-testid="photo-gallery"
      >
        <div className="flex items-center gap-3 pr-10 text-sm">
          <DialogTitle className="truncate text-sm font-medium text-white">{photo?.caption || t("photos.view")}</DialogTitle>
          <DialogDescription className="shrink-0 text-white/60" data-testid="gallery-counter">
            {n > 1 ? `${index + 1} / ${n}` : ""}
          </DialogDescription>
          {url && (
            <a href={url} download={`${photo?.caption || "photo"}-${photo?.sha256.slice(0, 8)}.${(photo?.mime ?? "image/jpeg").split("/")[1] ?? "jpg"}`} className="ml-auto text-white/70 hover:text-white" title={t("photos.download")} aria-label={t("photos.download")}>
              <Download className="size-4" />
            </a>
          )}
        </div>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center"
          onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
          onTouchEnd={(e) => {
            const start = touch.current;
            const end = e.changedTouches[0]?.clientX;
            touch.current = null;
            if (start == null || end == null || n < 2 || Math.abs(end - start) < 50) return;
            go(end < start ? 1 : -1);
          }}
        >
          {photo && <FullPhoto key={photo.sha256} photo={photo} onState={setUrl} />}
          {n > 1 && (
            <>
              <Button size="icon" variant="secondary" className="absolute top-1/2 left-1 size-10 -translate-y-1/2 rounded-full opacity-80" onClick={() => go(-1)} aria-label={t("photos.prev")}>
                <ChevronLeft />
              </Button>
              <Button size="icon" variant="secondary" className="absolute top-1/2 right-1 size-10 -translate-y-1/2 rounded-full opacity-80" onClick={() => go(1)} aria-label={t("photos.next")}>
                <ChevronRight />
              </Button>
            </>
          )}
        </div>

        {n > 1 && (
          <div className="flex shrink-0 justify-center gap-2 overflow-x-auto pb-1">
            {photos.map((p, i) => (
              <button
                key={`${p.sha256}-${i}`}
                type="button"
                onClick={() => setIndex(i)}
                className={cn("w-20 shrink-0 rounded-md ring-2 ring-transparent transition", i === index ? "ring-white" : "opacity-60 hover:opacity-100")}
                aria-label={`${i + 1}`}
              >
                <Thumb sha256={p.sha256} alt={p.caption ?? ""} />
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
