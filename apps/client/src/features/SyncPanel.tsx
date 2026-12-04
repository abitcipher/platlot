// Server sync: the status badge in the top bar and the sync window.
// Not connected: create the team workspace (admin password) or join one with
// an invite code. Connected: status, sync now, invites and devices (admin),
// photos (what this device keeps), problems to review, disconnect.
import { AlertTriangle, Cloud, CloudOff, Copy, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isDesktop } from "@/lib/desktop-log";
import { cn } from "@/lib/utils";
import { SyncError, type DeviceRow } from "@/sync/api";
import { PHOTO_MODES, type PhotoMode } from "@/blobs/store";
import { createSharedWorkspace, disconnect, joinWorkspace, resendEverything, savePhotoMode } from "@/sync/engine";

const time = (iso: string | null | undefined, lang: string) =>
  iso ? new Date(iso).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" }) : "—";

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return [isDesktop ? "Desktop" : "Browser", os].filter(Boolean).join(" · ");
}

/** Top-bar badge: sync state and changes waiting; opens the sync window. */
export function SyncBadge({ onOpen }: { onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const { pending, sync, syncStatus: s } = useApp();
  const Icon = s.state === "syncing" ? RefreshCw : s.state === "error" || s.state === "unauthorized" ? AlertTriangle : s.state === "ok" ? Cloud : CloudOff;
  const label =
    s.state === "off" || s.state === "ok"
      ? pending
        ? t("sync.pending", { count: pending })
        : t(s.state === "off" ? "sync.all_saved" : "sync.synced")
      : t(`sync.state_${s.state}`);
  const hint = !sync
    ? t("sync.local_only")
    : s.state === "ok"
      ? t("sync.last", { time: time(s.lastSync, i18n.language) })
      : (s.error ?? t(`sync.state_${s.state}`));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={onOpen} data-testid="sync-badge" data-state={s.state} aria-label={label} className="shrink-0">
          <Badge
            variant="outline"
            className={cn(
              "cursor-pointer gap-1.5 border-header-foreground/25 bg-header-foreground/10 py-1 text-header-foreground hover:bg-header-foreground/20",
              (s.state === "error" || s.state === "unauthorized") && "border-amber-300/60",
            )}
          >
            <Icon className={cn("size-3.5", s.state === "syncing" && "animate-spin")} />
            <span className="hidden lg:inline">{label}</span>
            {s.conflicts > 0 && <span className="rounded-full bg-amber-400 px-1.5 text-[10px] font-semibold text-black">{s.conflicts}</span>}
          </Badge>
        </button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

function errorText(t: TFunction, e: unknown): string {
  if (e instanceof SyncError) {
    const key = `sync.error_${e.code}`;
    const known = t(key, { defaultValue: "" });
    return known || e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export function SyncDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const { sync } = useApp();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="sync-dialog">
        <DialogHeader>
          <DialogTitle>{t("sync.title")}</DialogTitle>
          <DialogDescription>{sync ? t("sync.connected_hint") : t("sync.connect_hint")}</DialogDescription>
        </DialogHeader>
        {sync ? <Connected onClose={() => onOpenChange(false)} /> : <Connect onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Connect({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const { db, repo, reloadSync } = useApp();
  const [server, setServer] = useState("");
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (kind: "create" | "join") => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (kind === "create") {
        await createSharedWorkspace(db, repo, { server, password, workspaceName, deviceName });
        await reloadSync();
        toast.success(t("sync.created", { name: workspaceName.trim() }));
        onDone();
      } else if (await joinWorkspace(db, repo, { server, code, deviceName })) {
        // This device's rows moved to the team workspace: start over with it.
        toast.success(t("sync.joined_restart"));
        setTimeout(() => window.location.reload(), 1200);
      } else {
        await reloadSync();
        toast.success(t("sync.joined"));
        onDone();
      }
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  const common = (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="sync-server">{t("sync.server")}</Label>
        <Input id="sync-server" value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://platlot.example.com" required autoFocus />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sync-device">{t("sync.device_name")}</Label>
        <Input id="sync-device" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} required maxLength={80} />
      </div>
    </>
  );
  return (
    <Tabs defaultValue="join">
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="join">{t("sync.tab_join")}</TabsTrigger>
        <TabsTrigger value="create">{t("sync.tab_create")}</TabsTrigger>
      </TabsList>
      <TabsContent value="join">
        <form className="space-y-3 pt-2" onSubmit={submit("join")} data-testid="sync-join">
          {common}
          <div className="space-y-1.5">
            <Label htmlFor="sync-code">{t("sync.invite_code")}</Label>
            <Input id="sync-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="K7MQ-X2PA-9RTD" required className="font-mono uppercase" />
          </div>
          <p className="text-xs text-muted-foreground">{t("sync.join_hint")}</p>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {t("sync.join")}
            </Button>
          </DialogFooter>
        </form>
      </TabsContent>
      <TabsContent value="create">
        <form className="space-y-3 pt-2" onSubmit={submit("create")} data-testid="sync-create">
          {common}
          <div className="space-y-1.5">
            <Label htmlFor="sync-ws">{t("sync.workspace_name")}</Label>
            <Input id="sync-ws" value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} required maxLength={120} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sync-pw">{t("sync.admin_password")}</Label>
            <Input id="sync-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="off" />
          </div>
          <p className="text-xs text-muted-foreground">{t("sync.create_hint")}</p>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {t("sync.create")}
            </Button>
          </DialogFooter>
        </form>
      </TabsContent>
    </Tabs>
  );
}

interface ConflictRow {
  id: string;
  entity: string;
  row_id: string;
  reason: string;
  created_at: string;
}

function Connected({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { db, repo, sync, syncStatus: s, pending, syncNow, engine, reloadSync, revision, notifyChanged } = useApp();
  const [invite, setInvite] = useState<{ code: string; expires_at: string } | null>(null);
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const lang = i18n.language;

  const loadConflicts = useCallback(async () => {
    const res = await db.query<ConflictRow>(
      "SELECT id, entity, row_id, reason, created_at::text FROM sync_conflict WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100",
    );
    setConflicts(res.rows);
  }, [db]);
  useEffect(() => void loadConflicts(), [loadConflicts, s.conflicts, revision]);

  const loadDevices = useCallback(async () => {
    if (!engine || !sync?.admin) return;
    try {
      setDevices(await engine.api.devices());
    } catch {
      setDevices(null);
    }
  }, [engine, sync?.admin]);
  useEffect(() => void loadDevices(), [loadDevices]);

  if (!sync) return null;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-medium">{value}</span>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="divide-y rounded-md border px-3">
        {row(t("sync.workspace"), sync.workspaceName)}
        {row(t("sync.server"), sync.server)}
        {row(t("sync.device"), `${sync.deviceName}${sync.admin ? ` · ${t("sync.admin")}` : ""}`)}
        {row(t("sync.status"), <span data-testid="sync-state">{s.state === "ok" ? t("sync.synced") : t(`sync.state_${s.state}`)}</span>)}
        {row(t("sync.last_sync"), time(s.lastSync, lang))}
        {row(t("sync.waiting"), pending)}
      </div>
      {s.error && s.state !== "ok" && <p className="text-sm text-destructive">{s.error}</p>}
      {s.state === "unauthorized" && <p className="text-sm text-muted-foreground">{t("sync.unauthorized_hint")}</p>}
      {s.schemaMismatch && <p className="text-sm text-amber-700 dark:text-amber-400">{t("sync.schema_mismatch")}</p>}

      <section className="space-y-2">
        <Separator />
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="sync-photos" className="text-sm font-medium">
            {t("sync.photos")}
          </Label>
          <Select
            value={sync.photoMode}
            disabled={s.serverPhotos === false}
            onValueChange={async (v) => {
              await savePhotoMode(db, v as PhotoMode);
              await reloadSync();
            }}
          >
            <SelectTrigger id="sync-photos" className="w-56" data-testid="sync-photos">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PHOTO_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {t(`sync.photos_${m}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          {s.serverPhotos === false ? t("sync.photos_no_server") : t(`sync.photos_${sync.photoMode}_hint`)}
        </p>
        {s.photos && s.photos.toUpload + s.photos.toDownload > 0 && (
          <p className="text-xs" data-testid="sync-photos-progress">
            {t("sync.photos_progress", { up: s.photos.toUpload, down: s.photos.toDownload })}
          </p>
        )}
        {!!s.photos?.failed && <p className="text-xs text-amber-700 dark:text-amber-400">{t("sync.photos_failed", { count: s.photos.failed })}</p>}
        {s.photoError && <p className="text-xs text-destructive">{s.photoError}</p>}
      </section>

      {sync.admin && (
        <section className="space-y-2">
          <Separator />
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t("sync.invite_title")}</h3>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                try {
                  setInvite(await engine!.api.invite());
                } catch (e) {
                  toast.error(errorText(t, e));
                }
              }}
              data-testid="sync-invite"
            >
              {t("sync.invite_new")}
            </Button>
          </div>
          {invite && (
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2">
              <div>
                <div className="font-mono text-lg tracking-wider" data-testid="invite-code">
                  {invite.code}
                </div>
                <div className="text-xs text-muted-foreground">{t("sync.invite_expires", { time: time(invite.expires_at, lang) })}</div>
              </div>
              <Button size="icon" variant="ghost" onClick={() => void navigator.clipboard.writeText(invite.code).then(() => toast(t("action.copied")))}>
                <Copy />
              </Button>
            </div>
          )}
          {devices && (
            <ul className="divide-y rounded-md border text-sm">
              {devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className={cn("min-w-0", d.revoked_at && "text-muted-foreground line-through")}>
                    <div className="truncate font-medium">
                      {d.name}
                      {d.id === sync.deviceId && <span className="ml-1 text-xs font-normal text-muted-foreground">({t("sync.this_device")})</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">{t("sync.seen", { time: time(d.last_seen_at, lang) })}</div>
                  </div>
                  {!d.revoked_at && d.id !== sync.deviceId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      onClick={async () => {
                        if (!window.confirm(t("sync.revoke_confirm", { name: d.name }))) return;
                        try {
                          await engine!.api.revoke(d.id);
                          await loadDevices();
                        } catch (e) {
                          toast.error(errorText(t, e));
                        }
                      }}
                    >
                      {t("sync.revoke")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {conflicts.length > 0 && (
        <section className="space-y-2">
          <Separator />
          <h3 className="text-sm font-medium text-amber-700 dark:text-amber-400">{t("sync.conflicts_title", { count: conflicts.length })}</h3>
          <p className="text-xs text-muted-foreground">{t("sync.conflicts_hint")}</p>
          <ul className="max-h-48 divide-y overflow-y-auto rounded-md border text-sm" data-testid="sync-conflicts">
            {conflicts.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-xs text-muted-foreground">
                    {t(`entity.${c.entity}`, { defaultValue: c.entity })} · {time(c.created_at, lang)}
                  </div>
                  <div className="break-words">{c.reason}</div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await db.query("UPDATE sync_conflict SET resolved_at = now() WHERE id = $1", [c.id]);
                    await loadConflicts();
                    syncNow();
                  }}
                >
                  {t("sync.dismiss")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <Separator />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{t("sync.resend_hint")}</p>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={s.state === "syncing"}
            onClick={async () => {
              if (!window.confirm(t("sync.resend_confirm"))) return;
              const n = await resendEverything(db, repo);
              toast(t("sync.resend_done", { count: n }));
              await loadConflicts();
              notifyChanged();
              syncNow();
            }}
            data-testid="sync-resend"
          >
            {t("sync.resend")}
          </Button>
        </div>
      </section>

      <DialogFooter className="gap-2 sm:justify-between">
        <Button
          variant="ghost"
          className="text-destructive"
          onClick={async () => {
            if (!window.confirm(t("sync.disconnect_confirm"))) return;
            await disconnect(db);
            await reloadSync();
            onClose();
          }}
          data-testid="sync-disconnect"
        >
          {t("sync.disconnect")}
        </Button>
        <Button onClick={syncNow} disabled={s.state === "syncing" || s.state === "unauthorized"} data-testid="sync-now">
          <RefreshCw className={cn(s.state === "syncing" && "animate-spin")} /> {t("sync.now")}
        </Button>
      </DialogFooter>
    </div>
  );
}
