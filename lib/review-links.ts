import type { Bead } from "./schema";

// Sentence, emphasis and quote marks: a GFM autolink never ends with one.
const TRAILING_PROSE = /[.,:;!?*_~"'“”‘’]$/;
const CLOSER_OPENER: Record<string, string> = { ")": "(", "]": "[" };

const count = (text: string, char: string) => text.split(char).length - 1;

/**
 * The end of a link follows GFM's autolink rule: drop trailing prose marks, and
 * drop a closing ")" or "]" while the link holds more closers than openers of
 * that kind. Repeat until nothing changes, so "x/):", "x/)." and "x/.)" all end
 * at "x/", and "Foo_(bar)." ends at "Foo_(bar)".
 */
function trimLinkEnd(link: string): string {
  for (;;) {
    if (TRAILING_PROSE.test(link)) {
      link = link.slice(0, -1);
      continue;
    }
    const close = link.at(-1) ?? "";
    const open = CLOSER_OPENER[close];
    if (open && count(link, close) > count(link, open)) {
      link = link.slice(0, -1);
      continue;
    }
    return link;
  }
}

/** Links are review material, not a claim that a decision has been verified. */
export function reviewLinks(bead: Bead): string[] {
  const text = [bead.description, bead.notes, bead.design, ...(bead.comments ?? []).map(c => c.text)].filter(Boolean).join("\n");
  const candidates = text.match(/(?:https?:\/\/|attachment:\/\/|\/api\/p\/)[^\s<>"']+/gi) ?? [];
  const links = new Set<string>();
  for (const candidate of candidates) {
    const link = trimLinkEnd(candidate);
    if (link.startsWith("attachment://")) {
      const parts = link.slice("attachment://".length).split("/");
      if (parts.length >= 2 && parts.every(p => p && p !== "." && p !== "..")) links.add(link);
      continue;
    }
    try {
      const url = new URL(link, "https://scotty.invalid");
      if (link.startsWith("/")) {
        if (/^\/api\/p\/[^/]+\/attachments\/[^/]+\/[^/]+$/.test(url.pathname)) links.add(link);
      } else if (["http:", "https:"].includes(url.protocol) && url.hostname) links.add(link);
    } catch { /* Ignore malformed text rather than rendering an unusable link. */ }
  }
  return [...links];
}
