"use client";
import * as React from "react";
import { GateApproval } from "@/components/gate-approval";
import { useApp } from "@/components/app-context";
import { useAnswerOutbox } from "@/components/answer-outbox";
import { keepsFailedCard } from "@/lib/answer-outbox";
import { HumanAnswer } from "@/components/human-answer";
import { SnoozePanel, SnoozeToggle, SnoozedList } from "@/components/human-snooze";
import { isSnoozed } from "@/lib/human-snooze";
import { Icon, typeIconName } from "@/components/icons";
import { OriginBadge } from "@/components/board/bead-card";
import { beadOrigin } from "@/lib/attribution";
import { withBasePath } from "@/lib/base-path";
import {
  needsHuman,
  readyHumanGate,
  gateBlocks,
  typeColor,
  relTime,
} from "@/lib/beads-view";
import { reviewLinks } from "@/lib/review-links";
import { useViewerZone } from "@/hooks/use-viewer-zone";
import { formatDateTime } from "@/lib/viewer-zone";
import { api } from "@/lib/api-client";
import { DescriptionContent } from "@/components/description-content";
import type { Bead } from "@/lib/schema";

/**
 * Mission Control — "Needs You" decision inbox. Surfaces two kinds of items
 * waiting on a person:
 *   1. Beads an agent flagged for a decision (the `human` label, via `bd human`)
 *      — answered inline (comment, then close) or dismissed (close).
 *   2. Human-approval gates (`bd gate create --type human`) whose blockers are
 *      resolved — approved (closed, which unblocks dependents) from here so they
 *      don't sit invisibly waiting on the board (bead 8qc / gh-6).
 */
export function NeedsYouView() {
  const { beads, index } = useApp();
  const outbox = useAnswerOutbox();
  // An answered item leaves at the click; a failed write brings it back (age-6mk),
  // also when someone else closed the item meanwhile: its card says so.
  const inbox = React.useMemo(
    () => beads.filter((b) => (needsHuman(b) || keepsFailedCard(outbox.entry(b.id))) && !outbox.hidden(b.id)),
    [beads, outbox],
  );
  const gates = React.useMemo(
    () => beads.filter((b) => readyHumanGate(b, index)),
    [beads, index],
  );
  const total = inbox.length + gates.length;
  // Snoozed items wait for their time (bd defer --until), soonest first; they are not in the count.
  const snoozed = React.useMemo(
    () => beads.filter(isSnoozed).sort((a, b) => Date.parse(a.defer_until ?? "") - Date.parse(b.defer_until ?? "")),
    [beads],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border px-6 py-4">
        <Icon name="user" size={18} className="text-[var(--text-2)]" />
        <h1 className="text-[15px] font-[650]">Needs You</h1>
        <span className="text-[12px] text-[var(--text-3)]">
          · {total === 0 ? "nothing waiting" : `${total} waiting on you`}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {total === 0 ? (
          <div className="p-10 text-center text-[13px] text-[var(--text-3)]">
            🎉 Nothing needs you right now. Agents flag beads here with{" "}
            <span className="font-mono">bd human</span>, and human-approval gates
            (<span className="font-mono">bd gate create --type human</span>) show
            up once their blockers clear.
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            {gates.map((g) => (
              <GateCard key={g.id} gate={g} />
            ))}
            {inbox.map((b) => (
              <NeedsYouCard key={b.id} bead={b} />
            ))}
          </div>
        )}
        <SnoozedList items={snoozed} />
      </div>
    </div>
  );
}

/**
 * The full description, rendered as markdown like the detail drawer: the
 * person is deciding from this card, so a clamped plain-text excerpt hides
 * the context they need.
 */
function CardDescription({ bead }: { bead: Bead }) {
  const { projectId } = useApp();
  if (!bead.description) return null;
  return (
    <DescriptionContent
      text={bead.description}
      projectId={projectId}
      className="mb-3 text-[12.5px] leading-[1.5] text-[var(--text-2)]"
    />
  );
}

function ReviewLinks({ bead }: { bead: Bead }) {
  const { projectId } = useApp();
  const links = reviewLinks(bead);
  if (!links.length) return (
    <p className="mb-3 text-[12px] text-[var(--text-3)]">
      No supporting links found. Review the bead details before deciding.
    </p>
  );
  return (
    <div className="mb-3">
      <div className="mb-1 text-[11px] font-semibold text-[var(--text-3)]">Links &amp; attachments</div>
      <div data-review-links className="flex flex-wrap gap-[6px]">
        {links.map(link => {
          const attachment = link.startsWith("attachment://");
          const href = attachment ? api.attachments.urlFor(projectId, link) : withBasePath(link);
          const label = attachment || link.startsWith("/api/p/")
            ? `Attachment: ${link.split("/").at(-1)}` : link.replace(/^https?:\/\//i, "");
          return (
            <a key={link} href={href} target="_blank" rel="noopener noreferrer" title={href}
              className="flex h-8 max-w-[300px] items-center gap-[6px] rounded-[9px] border border-border bg-[var(--surface-2)] px-[11px] text-[12px] text-[var(--brand)] hover:underline">
              <Icon name="link" size={13} className="flex-shrink-0" />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A ready human-approval gate. "Approve" closes the gate (via `bd close`), which
 * resolves it and unblocks every bead depending on it.
 */
function GateCard({ gate }: { gate: Bead }) {
  const { beads, openDetail, selectedBeadId, selectBead } = useApp();
  const zone = useViewerZone();
  const blocks = React.useMemo(() => gateBlocks(gate.id, beads), [gate.id, beads]);

  return (
    <div
      role="button"
      tabIndex={0}
      data-keyboard-bead-id={gate.id}
      aria-current={selectedBeadId === gate.id ? "true" : undefined}
      onFocus={() => selectBead(gate.id)}
      className={`rounded-[12px] border bg-[var(--surface)] p-4 focus-visible:outline-none ${
        selectedBeadId === gate.id
          ? "border-[var(--brand)] ring-2 ring-[var(--brand)]/30"
          : "border-border"
      }`}
    >
      <div className="mb-1 flex items-center gap-2">
        <Icon name="gate" size={15} style={{ color: "var(--brand)" }} />
        <button
          onClick={() => openDetail(gate.id)}
          className="font-mono text-[11px] text-[var(--text-3)] hover:text-[var(--text)]"
        >
          {gate.id}
        </button>
        <span className="rounded-full border border-border bg-[var(--surface-2)] px-2 py-[1px] text-[10px] font-[650] uppercase tracking-wide text-[var(--text-2)]">
          Approval gate
        </span>
        <span className="flex-1" />
        <span title={formatDateTime(gate.updated_at, zone)} className="text-[11px] text-[var(--text-3)]">
          {relTime(gate.updated_at)}
        </span>
      </div>
      <button
        onClick={() => openDetail(gate.id)}
        className="mb-2 block text-left text-[14px] font-[600] leading-snug text-[var(--text)] hover:underline"
      >
        {gate.title}
      </button>
      <CardDescription bead={gate} />
      <ReviewLinks bead={gate} />
      {blocks.length > 0 && (
        <p className="mb-3 text-[12px] leading-[1.5] text-[var(--text-2)]">
          Approving unblocks{" "}
          {blocks.map((b, i) => (
            <React.Fragment key={b.id}>
              {i > 0 && ", "}
              <button
                onClick={() => openDetail(b.id)}
                className="font-mono text-[var(--text)] hover:underline"
              >
                {b.id}
              </button>
            </React.Fragment>
          ))}
          .
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <GateApproval id={gate.id} />
      </div>
    </div>
  );
}

function NeedsYouCard({ bead }: { bead: Bead }) {
  const { humanAllowlist, openDetail, selectedBeadId, selectBead } = useApp();
  const zone = useViewerZone();
  const o = beadOrigin(bead, humanAllowlist);
  const [snoozing, setSnoozing] = React.useState(false);

  return (
    <div
      role="button"
      tabIndex={0}
      data-keyboard-bead-id={bead.id}
      aria-current={selectedBeadId === bead.id ? "true" : undefined}
      onFocus={() => selectBead(bead.id)}
      className={`rounded-[12px] border bg-[var(--surface)] p-4 focus-visible:outline-none ${
        selectedBeadId === bead.id
          ? "border-[var(--brand)] ring-2 ring-[var(--brand)]/30"
          : "border-border"
      }`}
    >
      <div className="mb-1 flex items-center gap-2">
        <Icon name={typeIconName(bead.issue_type)} size={14} style={{ color: typeColor(bead.issue_type) }} />
        <button
          onClick={() => openDetail(bead.id)}
          className="font-mono text-[11px] text-[var(--text-3)] hover:text-[var(--text)]"
        >
          {bead.id}
        </button>
        <OriginBadge origin={o} title={o === "human" ? "Human" : "Agent"} />
        <span className="flex-1" />
        <span title={formatDateTime(bead.updated_at, zone)} className="text-[11px] text-[var(--text-3)]">
          {relTime(bead.updated_at)}
        </span>
      </div>
      <button
        onClick={() => openDetail(bead.id)}
        className="mb-2 block text-left text-[14px] font-[600] leading-snug text-[var(--text)] hover:underline"
      >
        {bead.title}
      </button>
      <CardDescription bead={bead} />
      <ReviewLinks bead={bead} />
      <HumanAnswer bead={bead}
        actions={<SnoozeToggle bead={bead} open={snoozing} onToggle={() => setSnoozing((open) => !open)} />} />
      {snoozing && <SnoozePanel bead={bead} onClose={() => setSnoozing(false)} />}
    </div>
  );
}
