// The sync server's HTTP API (crates/server). Every call but creating and
// joining a workspace carries the device token.
import type { RemoteChange, Row } from "@/db/repository";

/** An API error. `code` is the server's error code, or "network" when it could not be reached. */
export class SyncError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export interface Session {
  device_id: string;
  token: string;
  workspace: { id: string; name: string };
  admin: boolean;
}

export interface Me {
  device: { id: string; name: string; admin: boolean };
  workspace: { id: string; name: string };
  schema: string;
  /** The server stores photos. */
  photos: boolean;
}

export type BlobKind = "original" | "thumb";

export interface DeviceRow {
  id: string;
  name: string;
  role: "admin" | "member";
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface OutgoingChange {
  mutation_id: string;
  entity: string;
  row_id: string;
  op: "upsert" | "delete";
  patch: Row;
  hlc: string;
  created_at?: string;
}

export interface PushResult {
  mutation_id: string;
  status: "applied" | "duplicate" | "rejected";
  reason?: string;
  remote?: Row;
  /** The row's id on the server when it was merged with the same row from another device. */
  row_id?: string;
}

export interface PullResponse {
  changes: RemoteChange[];
  last_seq: number;
  more: boolean;
}

/** "sync.example.com:8080" → "http://sync.example.com:8080"; no trailing slash. */
export function serverUrl(input: string): string {
  const s = input.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

export class SyncApi {
  constructor(
    readonly server: string,
    private readonly token?: string,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(`${this.server}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new SyncError("network", e instanceof Error ? e.message : String(e));
    }
    const text = await res.text();
    const data: unknown = text ? safeJson(text) : null;
    if (!res.ok) {
      const err = (data ?? {}) as { error?: string; message?: string };
      throw new SyncError(err.error ?? `http_${res.status}`, err.message ?? (text.slice(0, 200) || res.statusText), res.status);
    }
    return data as T;
  }

  createWorkspace(req: { admin_password: string; workspace_id: string; workspace_name: string; device_name: string }) {
    return this.call<Session>("POST", "/api/workspaces", req);
  }
  join(req: { code: string; device_name: string }) {
    return this.call<Session>("POST", "/api/join", req);
  }
  me() {
    return this.call<Me>("GET", "/api/me");
  }
  invite() {
    return this.call<{ code: string; expires_at: string }>("POST", "/api/invites");
  }
  devices() {
    return this.call<DeviceRow[]>("GET", "/api/devices");
  }
  revoke(id: string) {
    return this.call<null>("POST", `/api/devices/${encodeURIComponent(id)}/revoke`);
  }
  push(changes: OutgoingChange[]) {
    return this.call<{ results: PushResult[] }>("POST", "/sync/push", { changes }, 60_000);
  }
  pull(since: number) {
    return this.call<PullResponse>("GET", `/sync/pull?since=${since}`, undefined, 60_000);
  }
  /** Which of these files (and previews) the server does not have yet. */
  missingBlobs(sha256: string[]) {
    return this.call<{ originals: string[]; thumbs: string[] }>("POST", "/blobs/missing", { sha256 });
  }

  private async raw(method: string, path: string, body?: Blob, timeoutMs = 120_000): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body) headers["content-type"] = body.type || "application/octet-stream";
    try {
      return await fetch(`${this.server}${path}`, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new SyncError("network", e instanceof Error ? e.message : String(e));
    }
  }

  private static async fail(res: Response): Promise<never> {
    const data = safeJson(await res.text()) as { error?: string; message?: string } | null;
    throw new SyncError(data?.error ?? `http_${res.status}`, data?.message ?? res.statusText, res.status);
  }

  async uploadBlob(sha256: string, blob: Blob, kind: BlobKind): Promise<void> {
    const res = await this.raw("PUT", `/blobs/${sha256}?kind=${kind}`, blob);
    if (!res.ok) await SyncApi.fail(res);
  }

  /** The file, or null when the server does not have it (yet). */
  async downloadBlob(sha256: string, kind: BlobKind): Promise<Blob | null> {
    const res = await this.raw("GET", `/blobs/${sha256}?kind=${kind}`);
    if (res.status === 404) return null;
    if (!res.ok) await SyncApi.fail(res);
    return res.blob();
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
