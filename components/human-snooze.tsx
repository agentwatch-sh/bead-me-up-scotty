"use client";
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useApp } from "@/components/app-context";
import { useAnswerOutbox } from "@/components/answer-outbox";
import { Icon } from "@/components/icons";
import { beadsKey } from "@/hooks/use-beads";
import { useViewerZone } from "@/hooks/use-viewer-zone";
import { ApiError, api, type BeadsResponse } from "@/lib/api-client";
import {
  SNOOZE_MAX_MS, SNOOZE_MIN_MS, SNOOZE_NOTE_MAX, SNOOZE_PRESETS,
  presetUntil, renderSnooze, renderUnsnooze, snoozeNote, trimSnoozeNote, wallToUtc, wallValue, type SnoozeBody,
} from "@/lib/human-snooze";
import { formatDateTime, zoneLetters } from "@/lib/viewer-zone";
import type { Bead } from "@/lib/schema";

const quietButton = "h-8 rounded-lg border border-border bg-[var(--surface-2)] px-3 text-[12.5px] font-[550] text-[var(--text-2)] hover:bg-[var(--surface-3)] disabled:opacity-50";

/**
 * Send a snooze or a Bring back now to the human route, and put its result in
 * the board's list at once: the item leaves Needs You (or comes back) at the
 * answer, before the next list. The list then loads again.
 */
function useSnoozeAct(bead: Bead) {
  const { projectId, meta } = useApp();
  const qc = useQueryClient();
  const zone = useViewerZone();
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const act = async (body: SnoozeBody): Promise<boolean> => {
    setSending(true);
    setError(null);
    try {
      const result = await api.human.snooze(projectId, bead.id, body);
      const comment = { author: meta?.humanActor ?? "", text: body.action === "snooze" ? renderSnooze(body.until, body.note) : renderUnsnooze() };
      const patch: Partial<Bead> = body.action === "snooze"
        ? { status: result.status ?? "deferred", defer_until: result.defer_until ?? body.until }
        : { status: result.status ?? "open", defer_until: null };
      qc.setQueryData<BeadsResponse>(beadsKey(projectId), (prev) => prev && {
        ...prev,
        beads: prev.beads.map((b) => (b.id === bead.id ? { ...b, ...patch, comments: [...(b.comments ?? []), comment] } : b)),
      });
      void qc.invalidateQueries({ queryKey: beadsKey(projectId) });
      toast.success(body.action === "snooze"
        ? `Snoozed until ${formatDateTime(body.until, zone)} · bd defer`
        : "Back in Needs You · bd undefer");
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message
        : "The board did not answer. The change may or may not be saved: refresh to check.");
      return false;
    } finally {
      setSending(false);
    }
  };
  return { act, sending, error, clearError: () => setError(null) };
}

/** The Snooze button in a Needs You card's action row; the card shows SnoozePanel below the row. */
export function SnoozeToggle({ bead, open, onToggle }: { bead: Bead; open: boolean; onToggle: () => void }) {
  const { readOnly } = useApp();
  const outbox = useAnswerOutbox();
  const disabled = readOnly || outbox.entry(bead.id)?.state === "sending";
  return (
    <button type="button" disabled={disabled} aria-expanded={open} aria-controls={`snooze-${bead.id}`} onClick={onToggle}
      className={`${quietButton} flex items-center gap-[6px]`}>
      <Icon name="clock" size={14} /> Snooze
    </button>
  );
}

/**
 * Snooze a Needs You item: the person is blocked and cannot act on it until a
 * time. The item leaves Needs You and its count until then; it comes back at
 * the time, or with Bring back now in the Snoozed list. A choice of time sends
 * the snooze, with the note when one is written.
 */
export function SnoozePanel({ bead, onClose }: { bead: Bead; onClose: () => void }) {
  const { readOnly } = useApp();
  const outbox = useAnswerOutbox();
  const zone = useViewerZone();
  const { act, sending, error, clearError } = useSnoozeAct(bead);
  const [note, setNote] = React.useState("");
  const [picking, setPicking] = React.useState(false);
  const [wall, setWall] = React.useState("");
  const [now, setNow] = React.useState(() => Date.now());
  // Trimmed as agentwatch's record takes it (Python's strip()), so the route takes it too.
  const trimmed = trimSnoozeNote(note);
  const length = Array.from(trimmed).length;
  const tooLong = length > SNOOZE_NOTE_MAX;
  const disabled = readOnly || sending || outbox.entry(bead.id)?.state === "sending";
  const picked = wall ? wallToUtc(wall, zone) : null;
  const pickedAhead = picked ? Date.parse(picked) - now : NaN;
  const pickedOk = picked !== null && pickedAhead >= SNOOZE_MIN_MS && pickedAhead <= SNOOZE_MAX_MS;
  const letters = zoneLetters(now, zone);
  const send = async (until: string) => {
    if (tooLong) return;
    if (await act({ action: "snooze", until, note: trimmed })) onClose();
  };
  const edit = (fn: () => void) => { clearError(); fn(); };

  return (
    <div id={`snooze-${bead.id}`} data-snooze-panel={bead.id}
      className="mt-3 rounded-[12px] border border-border bg-[var(--surface-2)] p-3">
      <p className="mb-2 text-[12px] text-[var(--text-2)]">
        Blocked? Snooze it: the item leaves Needs You and comes back at the time you choose. The agent is told.
      </p>
      <label className="mb-1 block text-[11px] font-semibold text-[var(--text-3)]" htmlFor={`snooze-note-${bead.id}`}>
        Why you are blocked (optional)
      </label>
      <textarea id={`snooze-note-${bead.id}`} disabled={disabled} value={note} rows={2}
        onChange={(e) => edit(() => setNote(e.target.value))}
        placeholder="For example: I need the new laptop first."
        className="w-full resize-y rounded-[9px] border border-border bg-[var(--surface)] p-[9px_11px] text-[13px] leading-[1.5] text-[var(--text)] outline-none focus:border-[var(--brand)]" />
      <p className={`mb-2 text-right text-[11px] ${tooLong ? "text-red-500" : "text-[var(--text-3)]"}`}>
        {length}/{SNOOZE_NOTE_MAX}{tooLong ? " · the note is too long" : ""}
      </p>
      <div role="group" aria-label="Snooze for" className="flex flex-wrap items-center gap-2">
        {SNOOZE_PRESETS.map((preset) => (
          <button key={preset.id} type="button" disabled={disabled || tooLong}
            title={`Back at ${formatDateTime(now + preset.ms, zone)}`}
            onClick={() => void send(presetUntil(preset.ms, Date.now()))}
            className={quietButton}>{preset.label}</button>
        ))}
        <button type="button" disabled={disabled} aria-pressed={picking}
          style={picking ? { borderColor: "var(--brand)", boxShadow: "0 0 0 1px var(--brand)" } : undefined}
          onClick={() => edit(() => {
            const at = Date.now();
            setNow(at);
            setPicking((p) => !p);
            if (!wall) setWall(wallValue(at + 24 * 60 * 60 * 1000, zone));
          })}
          className={quietButton}>A date and time…</button>
      </div>
      {picking && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="text-[12px] text-[var(--text-2)]" htmlFor={`snooze-at-${bead.id}`}>Back at</label>
          <input id={`snooze-at-${bead.id}`} type="datetime-local" disabled={disabled} value={wall}
            min={wallValue(now + SNOOZE_MIN_MS, zone)} max={wallValue(now + SNOOZE_MAX_MS, zone)}
            onChange={(e) => edit(() => { setNow(Date.now()); setWall(e.target.value); })}
            className="h-8 rounded-lg border border-border bg-[var(--surface)] px-2 text-[12.5px] text-[var(--text)] outline-none focus:border-[var(--brand)]" />
          <span className="text-[12px] text-[var(--text-3)]">{letters}</span>
          <button type="button" disabled={disabled || tooLong || !pickedOk} onClick={() => picked && void send(picked)}
            className="flex h-8 items-center gap-[6px] rounded-lg bg-[var(--brand)] px-3 text-[12.5px] font-[550] text-white disabled:opacity-50">
            <Icon name="clock" size={14} /> Snooze until then
          </button>
          {wall && picked === null && <p className="w-full text-[12px] text-[var(--text-3)]">This time does not exist in your zone: the clocks change then. Choose another time.</p>}
          {picked !== null && !pickedOk && <p className="w-full text-[12px] text-[var(--text-3)]">Choose a time 10 minutes to 90 days from now.</p>}
        </div>
      )}
      {sending && <p className="mt-2 text-[12px] text-[var(--text-3)]">Snoozing…</p>}
      {error && <p role="alert" className="mt-2 text-[12px] text-red-500">{error}</p>}
      <div className="mt-2 flex justify-end">
        <button type="button" disabled={sending} onClick={onClose} className={quietButton}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * "Snoozed (N)": the items that wait for their time, collapsed, at the end of
 * Needs You. Each shows its title, when it comes back, its note, and Bring back now.
 */
export function SnoozedList({ items }: { items: Bead[] }) {
  const [open, setOpen] = React.useState(false);
  if (items.length === 0) return null;
  return (
    <section data-snoozed-list className="mx-auto mt-6 max-w-3xl">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 text-[12.5px] font-[650] text-[var(--text-2)] hover:text-[var(--text)]">
        <Icon name="chevron" size={14} style={{ transform: open ? undefined : "rotate(-90deg)" }} />
        Snoozed ({items.length})
      </button>
      {open && (
        <ul className="mt-2 flex flex-col gap-2">
          {items.map((b) => <SnoozedItem key={b.id} bead={b} />)}
        </ul>
      )}
    </section>
  );
}

function SnoozedItem({ bead }: { bead: Bead }) {
  const { openDetail, readOnly, meta } = useApp();
  const zone = useViewerZone();
  const { act, sending, error } = useSnoozeAct(bead);
  const note = snoozeNote(bead, meta?.humanActor);
  return (
    <li data-snoozed-item={bead.id} className="rounded-[12px] border border-border bg-[var(--surface)] p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <button type="button" onClick={() => openDetail(bead.id)}
            className="block text-left text-[13.5px] font-[600] leading-snug text-[var(--text)] hover:underline">
            {bead.title}
          </button>
          <p className="mt-1 text-[12px] text-[var(--text-2)]">
            <span className="font-mono text-[11px] text-[var(--text-3)]">{bead.id}</span>
            {" · "}Back in Needs You at {formatDateTime(bead.defer_until, zone)}
          </p>
          {note && <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-[var(--text-2)]">Your note: {note}</p>}
        </div>
        <button type="button" disabled={readOnly || sending} onClick={() => void act({ action: "unsnooze" })} className={quietButton}>
          {sending ? "Bringing back…" : "Bring back now"}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-[12px] text-red-500">{error}</p>}
    </li>
  );
}
