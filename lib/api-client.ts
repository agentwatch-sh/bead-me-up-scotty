import type { HumanBody } from "@/lib/human-validate";
import type { SnoozeBody } from "@/lib/human-snooze";
import { renderChoice, renderGroup, type QuestionAnswer, type HumanChoice } from "@/lib/human-choices";
import { basePath } from "./base-path";
import type { Bead, CreateInput, UpdateInput, DepType } from "./schema";
import type { UpdateStatus, UpdateResult, UpdateChannel, UpdateTarget } from "./update-types";

export interface Meta {
  kind: "bd" | "demo";
  humanActor: string;
  humanAllowlist: string[];
  pollIntervalMs: number;
  gamification?: boolean;
  /** Where the manual board order is stored (see Settings). */
  orderStore?: "local" | "beads";
  /** Viewer mode (SCOTTY_READ_ONLY): the server refuses writes; the UI hides them. */
  readOnly?: boolean;
  /** Label prefix (SCOTTY_LANE_PREFIX) that partitions work into Focus-view lane chips. */
  lanePrefix?: string | null;
  /** The repo references provider of this project (SCOTTY_REPO_REFS_URL), or null. */
  repoRefsUrl?: string | null;
  /** The URL of the viewer's zone (SCOTTY_VIEWER_ZONE_URL, lib/viewer-zone.ts), or null: the browser's zone. */
  viewerZoneUrl?: string | null;
  /** To Review's cite check (SCOTTY_CITE_CHECK_URL, lib/review.ts citeCheckBody), or null: no cited answer shows as checked. */
  citeCheckUrl?: string | null;
  /** SCOTTY_HUMAN_RESPOND=keep-open: Respond and Dismiss remove the `human` label and leave the item open. */
  humanKeepOpen?: boolean;
}
export interface BeadsResponse {
  beads: Bead[];
  meta: Meta;
  /** When this browser requested the list (Date.now()); set by useBeads, not the server. */
  startedAt?: number;
}

export interface ActivityItem {
  id: string;
  issueId: string;
  title: string;
  actor: string;
  origin: "human" | "agent";
  action: string;
  detail?: string;
  at: string;
}
export interface ActivityResponse {
  items: ActivityItem[];
}

export interface InsightsData {
  days: number;
  throughput: { date: string; human: number; agent: number; total: number }[];
  createdClosed: { date: string; created: number; closed: number }[];
  cycle: {
    overall: { p50: number; p90: number; count: number };
    human: { p50: number; p90: number; count: number };
    agent: { p50: number; p90: number; count: number };
  };
  aging: { id: string; title: string; days: number; origin: "human" | "agent" }[];
  columns: { id: string; name: string; color: string; count: number }[];
  hasEvents: boolean;
}

export interface AssistResult {
  description: string;
  acceptance: string;
  labels: string[];
  duplicates: { id: string; title: string; reason: string }[];
}

export interface ActorStat {
  actor: string;
  origin: "human" | "agent";
  xp: number;
  closed: number;
  currentStreak: number;
  longestStreak: number;
}
export interface Badge {
  key: string;
  label: string;
  description: string;
  earned: boolean;
}
export interface GamificationData {
  actors: ActorStat[];
  totalXp: number;
  totalClosed: number;
  you: ActorStat & { level: number; intoLevel: number; span: number; progress: number; badges: Badge[] };
}

export interface ProjectInfo {
  id: string;
  name: string;
  path: string | null;
  addedAt?: string;
  lastOpened?: string;
  hasBeads: boolean;
}
export interface ProjectsResponse {
  projects: ProjectInfo[];
}

export interface DoctorResponse {
  kind: "bd" | "demo";
  ok: boolean;
  version?: string;
  repoPath: string;
  message: string;
  project: { id: string; name: string; path: string | null } | null;
  config: {
    humanActor: string;
    humanAllowlist: string[];
    pollIntervalMs: number;
  };
}

export interface FsEntry {
  name: string;
  path: string;
  hasBeads: boolean;
}
export interface FsResponse {
  path: string;
  parent: string | null;
  home: string;
  hasBeads: boolean;
  entries: FsEntry[];
}
// Self-update wire types live in a shared, non-server-only module so the client
// and lib/self-update.ts can't drift apart. Re-exported here for existing callers.
export type { UpdateStatus, UpdateStep, UpdateResult } from "./update-types";

/**
 * An error from the scotty API that preserves the server's machine-stable
 * `code` and any raw `detail`. The plain `Error` thrown before this dropped
 * both, so the UI had nothing to key off but the message string.
 */
export class ApiError extends Error {
  code?: string;
  detail?: string;
  status: number;
  constructor(message: string, status: number, code?: string, detail?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/**
 * The one copy of the human-answer request bodies. The server rejects a text
 * that does not match its snapshots, so the Needs You route and the To Review
 * Reverse both build their bodies here.
 */
export const humanBody = {
  submit: (action: "respond" | "dismiss", answers: QuestionAnswer[]): HumanBody =>
    ({ action, answers, text: renderGroup(answers) }),
  decline: (text: string): HumanBody => ({ action: "decline", text }),
  // `note` is what the person typed with a choice; the caller's `text` already holds it.
  respond: (text: string, choice?: HumanChoice, choices?: HumanChoice[], note?: string): HumanBody =>
    ({ action: "respond", text, ...(choice ? { choice } : {}), ...(choices ? { choices } : {}), ...(note !== undefined ? { note } : {}) }),
  // With no option to record, a Dismiss keeps the person's comment as its own comment.
  dismiss: (choice?: HumanChoice, note?: string): HumanBody =>
    ({ action: "dismiss", ...(choice ? { choice, text: renderChoice(choice, note), ...(note !== undefined ? { note } : {}) } : note !== undefined ? { text: note } : {}) }),
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const b = body as { error?: string; code?: string; detail?: string };
    throw new ApiError(
      b.error || `Request failed (${res.status})`,
      res.status,
      b.code,
      b.detail,
    );
  }
  return body as T;
}

const enc = encodeURIComponent;
// Where the HTTP API is rooted. Defaults to the app's base path (so the UI works
// under SCOTTY_BASE_PATH); NEXT_PUBLIC_SCOTTY_API_ROOT overrides it at build
// time, and setApiRoot() at runtime, for a client that reaches the API through
// a different prefix. "" means the origin root.
let apiRoot = (process.env.NEXT_PUBLIC_SCOTTY_API_ROOT ?? basePath).replace(/\/+$/, "");

/** Set the URL prefix every API call is made under, e.g. "/api/tracker". */
export function setApiRoot(root: string): void {
  apiRoot = root.replace(/\/+$/, "");
}

const base = (projectId: string) => `${apiRoot}/api/p/${enc(projectId)}`;

export const api = {
  viewerMode: () => request<{ readOnly: boolean }>(`${apiRoot}/api/viewer-mode`, { cache: "no-store" }),
  setViewerMode: (readOnly: boolean) => request<{ readOnly: boolean }>(`${apiRoot}/api/viewer-mode`, {
    method: "PUT", body: JSON.stringify({ readOnly }),
  }),
  list: (projectId: string, signal?: AbortSignal) => request<BeadsResponse>(`${base(projectId)}/beads`, { signal }),
  get: (projectId: string, id: string, signal?: AbortSignal) => request<Bead>(`${base(projectId)}/beads/${enc(id)}`, { signal }),
  create: (projectId: string, input: CreateInput) =>
    request<Bead>(`${base(projectId)}/beads`, { method: "POST", body: JSON.stringify(input) }),
  update: (projectId: string, id: string, patch: UpdateInput) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  setStatus: (projectId: string, id: string, status: string, reason?: string) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/status`, {
      method: "POST",
      body: JSON.stringify({ status, reason }),
    }),
  remove: (projectId: string, id: string) =>
    request<{ deleted: string }>(`${base(projectId)}/beads/${enc(id)}`, { method: "DELETE" }),
  addComment: (projectId: string, id: string, text: string) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/comments`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  addDep: (projectId: string, id: string, depends_on_id: string, type: DepType) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/deps`, {
      method: "POST",
      body: JSON.stringify({ depends_on_id, type }),
    }),
  removeDep: (projectId: string, id: string, depends_on_id: string) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/deps`, {
      method: "DELETE",
      body: JSON.stringify({ depends_on_id }),
    }),
  createGate: (projectId: string, id: string, reason?: string) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/gate`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  archive: (projectId: string, id: string) =>
    request<Bead>(`${base(projectId)}/beads/${enc(id)}/archive`, { method: "POST" }),
  doctor: (projectId: string) => request<DoctorResponse>(`${base(projectId)}/doctor`),

  activity: (projectId: string) => request<ActivityResponse>(`${base(projectId)}/activity`),

  insights: (projectId: string, days: number) =>
    request<InsightsData>(`${base(projectId)}/insights?days=${days}`),

  gamification: (projectId: string) =>
    request<GamificationData>(`${base(projectId)}/gamification`),

  assist: (projectId: string, id: string) =>
    request<AssistResult>(`${base(projectId)}/beads/${enc(id)}/assist`, { method: "POST" }),

  // Act on a "Needs You" (human-labelled) bead, mirroring `bd human`.
  // The body comes from `humanBody` (respond, dismiss, decline, a group of answers).
  human: {
    answer: (projectId: string, id: string, body: HumanBody, signal?: AbortSignal) =>
      request<Bead>(`${base(projectId)}/beads/${enc(id)}/human`, {
        method: "POST",
        body: JSON.stringify(body),
        signal,
      }),
    // Snooze, or Bring back now (lib/human-snooze.ts). The answer is the item, or `{id}` when only its read failed.
    snooze: (projectId: string, id: string, body: SnoozeBody) =>
      request<Partial<Bead> & { id: string }>(`${base(projectId)}/beads/${enc(id)}/human`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
  },

  // Review a manager's answer to an agent's question: keep it, or reverse it.
  review: {
    accept: (projectId: string, id: string, signal?: AbortSignal, clickId?: string) =>
      request<Bead>(`${base(projectId)}/beads/${enc(id)}/review`, {
        method: "POST",
        body: JSON.stringify({ action: "accept", ...(clickId ? { click_id: clickId } : {}) }),
        signal,
      }),
    reverse: (projectId: string, id: string, answer: HumanBody, signal?: AbortSignal, clickId?: string) =>
      request<Bead & { warning?: string }>(`${base(projectId)}/beads/${enc(id)}/review`, {
        method: "POST",
        body: JSON.stringify({ action: "reverse", answer, ...(clickId ? { click_id: clickId } : {}) }),
        signal,
      }),
  },

  // Manual per-column board ordering (stored in app config, not in beads).
  order: {
    get: (projectId: string) =>
      request<{ orders: Record<string, string[]> }>(`${base(projectId)}/order`),
    set: (projectId: string, columnId: string, ids: string[]) =>
      request<{ orders: Record<string, string[]> }>(`${base(projectId)}/order`, {
        method: "PUT",
        body: JSON.stringify({ columnId, ids }),
      }),
  },

  // Image attachments stored under <repo>/.beads/attachments/<beadId>/.
  attachments: {
    upload: async (projectId: string, beadId: string, file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("beadId", beadId);
      // No JSON Content-Type — let the browser set the multipart boundary.
      const res = await fetch(`${base(projectId)}/attachments`, { method: "POST", body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `Upload failed (${res.status})`);
      }
      return body as { ref: string; url: string; name: string };
    },
    finalize: (projectId: string, draftId: string, beadId: string) =>
      request<{ moved: boolean }>(`${base(projectId)}/attachments`, {
        method: "PUT",
        body: JSON.stringify({ draftId, beadId }),
      }),
    /** Map an `attachment://<beadId>/<file>` ref to its serve URL. */
    urlFor: (projectId: string, ref: string) => {
      const rel = ref.replace(/^attachment:\/\//, "");
      // encodeURIComponent leaves "." and ".." alone, and the browser would
      // resolve them, steering a ref from bead text to another same-origin URL.
      const encoded = rel
        .split("/")
        .filter((segment) => segment && segment !== "." && segment !== "..")
        .map(encodeURIComponent)
        .join("/");
      return `${base(projectId)}/attachments/${encoded}`;
    },
  },

  // Publish/showcase: build a static Eleventy site from a project's beads.
  showcase: {
    build: (
      projectId: string,
      opts: {
        template: string;
        title: string;
        scope: "project" | "all";
        stats: boolean;
        search: boolean;
        gamification?: boolean;
      },
    ) =>
      request<{ outDir: string; indexPath: string; count: number }>(`${base(projectId)}/publish`, {
        method: "POST",
        body: JSON.stringify({ action: "build", ...opts }),
      }),
    open: (projectId: string, path: string) =>
      request<{ opened: boolean }>(`${base(projectId)}/publish`, {
        method: "POST",
        body: JSON.stringify({ action: "open", path }),
      }),
    deploy: (projectId: string, path: string) =>
      request<{ deployed: boolean; url?: string; error?: string; hint?: string }>(`${base(projectId)}/publish`, {
        method: "POST",
        body: JSON.stringify({ action: "deploy", path }),
      }),
  },

  // Self-update (bead bgb) — app-level, not project-scoped. Named `selfUpdate`
  // to avoid colliding with `update` (the per-bead PATCH method above).
  selfUpdate: {
    check: (channel: UpdateChannel = "stable") => request<UpdateStatus>(`${apiRoot}/api/update/check?channel=${channel}`),
    run: (target: UpdateTarget) => request<UpdateResult>(`${apiRoot}/api/update/run`, { method: "POST", body: JSON.stringify(target) }),
  },

  saveConfig: (patch: Record<string, unknown>) =>
    request<DoctorResponse["config"]>(`${apiRoot}/api/config`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  projects: {
    list: () => request<ProjectsResponse>(`${apiRoot}/api/projects`),
    add: (path: string) =>
      request<ProjectInfo>(`${apiRoot}/api/projects`, { method: "POST", body: JSON.stringify({ path }) }),
    remove: (id: string) =>
      request<{ removed: string }>(`${apiRoot}/api/projects/${enc(id)}`, { method: "DELETE" }),
    rename: (id: string, name: string) =>
      request<ProjectInfo>(`${apiRoot}/api/projects/${enc(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
  },

  fs: {
    browse: (path?: string) =>
      request<FsResponse>(`${apiRoot}/api/fs${path ? `?path=${enc(path)}` : ""}`),
  },
};
