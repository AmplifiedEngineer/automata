import type { Memory, Journal } from "#/src/application/ports/workflow.ts";
import type { Recollection } from "#/src/domain/model.ts";

const words = (value: string) =>
  new Set(
    (value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? []).filter(
      (word) =>
        !/^(the|and|for|with|from|that|this|was|were|are|has|have|how|why|what|which|when|where|into|then|than|ticket|issue)$/u.test(
          word,
        ),
    ),
  );

export class LocalJournalMemory implements Memory {
  private journal: Journal;
  constructor(journal: Journal) {
    this.journal = journal;
  }

  async sync() {}

  async recall(repo: string, query: string): Promise<Recollection> {
    const terms = words(query);
    const priority: Record<string, number> = {
      correction: 5,
      lesson: 4,
      "completed-change": 3,
      repair: 2,
      plan: 1.5,
      "self-review": 1,
    };
    const events = this.journal.memoryEvents(repo);
    const candidates = events.flatMap((event, index) => {
      let detail: unknown;
      try {
        detail = JSON.parse(event.body);
      } catch {
        detail = event.body;
      }
      if (
        event.kind === "lesson" &&
        typeof detail === "object" &&
        detail !== null &&
        "status" in detail &&
        ["pending human feedback", "unverified retrospective"].includes(String(detail.status))
      )
        return [];
      const content = typeof detail === "string" ? detail : JSON.stringify(detail);
      const searchable = `${event.key} ${event.kind} ${content}`;
      const matched = [...words(searchable)].filter((word) => terms.has(word)).length;
      const recency = index / Math.max(1, events.length);
      return [{ event, content, score: matched * 4 + (priority[event.kind] ?? 0) + recency }];
    });
    const selected = candidates
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.event.id - a.event.id)
      .slice(0, 6)
      .sort((a, b) => a.event.id - b.event.id);
    return {
      text: selected
        .map(
          ({ event, content }) =>
            `${event.key} · ${event.kind} · ${event.at}\n${content.slice(0, 2200)}`,
        )
        .join("\n\n")
        .slice(0, 12000),
      degraded: ["liam_unavailable", "local_journal_memory"],
    };
  }
}

export class ResilientMemory implements Memory {
  private retryAt = 0;
  private failures = 0;
  private warned = false;
  private readonly now: () => number;
  private readonly retryBaseMs: number;

  private primary: Memory & { close?: () => void };
  private fallback: Memory;
  constructor(
    primary: Memory & { close?: () => void },
    fallback: Memory,
    options: { now?: () => number; retryBaseMs?: number } = {},
  ) {
    this.primary = primary;
    this.fallback = fallback;
    this.now = options.now ?? Date.now;
    this.retryBaseMs = options.retryBaseMs ?? 10_000;
  }

  get mode() {
    return this.warned ? "local-journal" : "liam";
  }

  private unavailable(error: unknown) {
    this.failures += 1;
    this.retryAt =
      this.now() + Math.min(300_000, this.retryBaseMs * 2 ** Math.min(this.failures - 1, 5));
    if (!this.warned) {
      console.warn(
        "Liam is unavailable; using the local journal for memory. " +
          (error instanceof Error ? error.message : String(error)),
      );
      this.warned = true;
    }
  }

  private recovered() {
    if (this.warned)
      console.info("Liam memory is available again; queued journal entries will sync.");
    this.failures = 0;
    this.retryAt = 0;
    this.warned = false;
  }

  async sync(journal: Journal) {
    if (this.now() < this.retryAt) return;
    try {
      await this.primary.sync(journal);
    } catch (error) {
      this.unavailable(error);
      // Keep the journal's export watermark unchanged so Liam can catch up later.
    }
  }

  async recall(repo: string, query: string): Promise<Recollection> {
    if (this.now() >= this.retryAt) {
      try {
        const result = await this.primary.recall(repo, query);
        this.recovered();
        return result;
      } catch (error) {
        this.unavailable(error);
      }
    }
    return this.fallback.recall(repo, query);
  }

  close() {
    this.primary.close?.();
  }
}
