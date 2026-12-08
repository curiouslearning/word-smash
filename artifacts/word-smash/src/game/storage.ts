import type { WordCompletion, PlaqueState, TutorialFlags } from './types';

/**
 * Per-child storage (third-party-game-spec §2.5, REQUIRED since Nov 2026).
 *
 * Up to four children share one device. The container passes `cr_child_id` in
 * the launch URL and never touches our storage, so keeping children apart is
 * the game's job: every learner key becomes `cr:<childId>:<the key we'd use>`.
 * With no child id (older containers, plain browser, dev) the key form is
 * unchanged, so existing saves keep loading.
 *
 * Only learner state is namespaced. We hold nothing else here — every `ws_*`
 * key is progress or a word queue — so the whole module namespaces uniformly.
 */
const ADOPTED_KEY = 'cr:legacy_adopted';
const LEGACY_PREFIX = 'ws_';

let childId = '';

/** Namespace a key for the active child; unchanged when no child is active. */
function ns(k: string): string {
  return childId ? `cr:${childId}:${k}` : k;
}

function key(lang: string, suffix: string): string {
  return ns(`${LEGACY_PREFIX}${lang}_${suffix}`);
}

/** The active child id, or '' outside a multi-child container. */
export function getChildId(): string {
  return childId;
}

/**
 * Establish the child namespace. Call once at startup, **before any saved
 * state is read or written** — `App` does this from the launch URL.
 *
 * When `legacyOwner` is set (the container sets `cr_legacy_owner=1` for
 * exactly one child per device, the first one), pre-`cr_child_id` saves are
 * adopted into that child's namespace, once per device. Legacy keys are left
 * in place — an older build may still read them — but are never read again
 * while a child id is present, so a second child starts from zero.
 *
 * Passing an empty id restores un-namespaced behaviour.
 */
export function initChildStorage(id: string, legacyOwner = false): void {
  childId = id || '';
  if (!childId || !legacyOwner) return;
  try {
    if (localStorage.getItem(ADOPTED_KEY) !== null) return;
    // Our legacy learner keys are every `ws_*` key — progress and queues, for
    // every language. Namespaced keys start with `cr:`, so they never match,
    // and adoption runs once, so it must cover all languages in this one pass.
    const legacyKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LEGACY_PREFIX)) legacyKeys.push(k);
    }
    for (const k of legacyKeys) {
      const value = localStorage.getItem(k);
      if (value !== null && localStorage.getItem(ns(k)) === null) {
        localStorage.setItem(ns(k), value);
      }
    }
    localStorage.setItem(ADOPTED_KEY, childId);
  } catch {
    /* storage unavailable: play on with empty state */
  }
}

export interface Progress {
  currentLevel: number;
  completions: Record<string, WordCompletion>;
  hammerStage: number;
  plaques: PlaqueState[];
  tutorial: TutorialFlags;
}

/**
 * Derive the authoritative per-word `highestLevel` and cumulative `playCount`
 * from the completions record. Completions are the source of truth: each
 * `WordCompletion` carries the running `highestLevel`/`playCount`, and its key
 * (`${wordId}_L${level}`) encodes the level even on legacy saves whose stored
 * `highestLevel` field predates that field.
 */
function deriveFromCompletions(
  completions: Record<string, WordCompletion>,
): { level: Map<string, number>; play: Map<string, number>; levelsPlayed: Map<string, number> } {
  const level = new Map<string, number>();
  const play = new Map<string, number>();
  // distinct levels completed per word — each completion key is `${wordId}_L${level}`
  const seenLevels = new Map<string, Set<number>>();
  for (const [k, c] of Object.entries(completions ?? {})) {
    if (!c || !c.wordId) continue;
    const wid = c.wordId;
    const m = k.match(/_L(\d+)$/);
    const parsedLvl = m ? Number(m[1]) : 0;
    const lvl = Math.max(c.highestLevel ?? 0, parsedLvl || 0);
    level.set(wid, Math.max(level.get(wid) ?? 0, lvl));
    play.set(wid, Math.max(play.get(wid) ?? 0, c.playCount ?? 0));
    if (parsedLvl) {
      const set = seenLevels.get(wid) ?? new Set<number>();
      set.add(parsedLvl);
      seenLevels.set(wid, set);
    }
  }
  const levelsPlayed = new Map<string, number>();
  for (const [wid, set] of seenLevels) levelsPlayed.set(wid, set.size);
  return { level, play, levelsPlayed };
}

/**
 * §6: ONE plaque per wordId. Old saves may hold several plaques for the same
 * word (ghost + no-ghost + replays each appended one). Collapse them: keep the
 * most-recently-touched position/z-order, and set play count + highest level
 * from the authoritative completions record (falling back to any explicit value
 * on the plaque itself). Legacy plaques predate the `highestLevel`/`playCount`
 * fields, so defaulting them to 1 would run replays at the wrong level — always
 * cross-reference completions.
 */
function dedupePlaques(
  raw: unknown[],
  completions: Record<string, WordCompletion>,
): PlaqueState[] {
  const { level: derivedLevel, play: derivedPlay, levelsPlayed: derivedLevelsPlayed } = deriveFromCompletions(completions);
  const byWord = new Map<string, PlaqueState>();
  (raw as PlaqueState[]).forEach((p, i) => {
    if (!p || !p.wordId) return;
    const existing = byWord.get(p.wordId);
    const normalized: PlaqueState = {
      plaqueId: p.plaqueId ?? `plq-${p.wordId}`,
      wordId: p.wordId,
      display: p.display,
      units: p.units ?? [],
      x: p.x,
      y: p.y,
      zOrder: p.zOrder ?? i,
      playCount: p.playCount ?? 0,
      highestLevel: p.highestLevel ?? 0,
      levelsPlayed: p.levelsPlayed ?? 0,
    };
    if (!existing) {
      byWord.set(p.wordId, normalized);
    } else {
      byWord.set(p.wordId, {
        ...normalized,
        plaqueId: existing.plaqueId,
        // most-recent wins for position/z (later entries were touched last)
        x: normalized.x,
        y: normalized.y,
        zOrder: Math.max(existing.zOrder, normalized.zOrder),
        // explicit per-plaque counts only ever appear on the new one-per-word
        // schema, so max (not sum) is correct and avoids double counting.
        playCount: Math.max(existing.playCount, normalized.playCount),
        highestLevel: Math.max(existing.highestLevel, normalized.highestLevel),
        levelsPlayed: Math.max(existing.levelsPlayed, normalized.levelsPlayed),
      });
    }
  });
  // reconcile each word against the authoritative completions record
  for (const [wid, plaque] of byWord) {
    byWord.set(wid, {
      ...plaque,
      playCount: Math.max(plaque.playCount, derivedPlay.get(wid) ?? 0, 1),
      highestLevel: Math.max(plaque.highestLevel, derivedLevel.get(wid) ?? 0, 1),
      levelsPlayed: Math.max(plaque.levelsPlayed, derivedLevelsPlayed.get(wid) ?? 0, 1),
    });
  }
  return Array.from(byWord.values());
}

export function getProgress(lang: string): Progress {
  try {
    const raw = localStorage.getItem(key(lang, 'progress'));
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        currentLevel: parsed.currentLevel ?? 1,
        completions: parsed.completions ?? {},
        hammerStage: parsed.hammerStage ?? 0,
        plaques: dedupePlaques(parsed.plaques ?? [], parsed.completions ?? {}),
        tutorial: { hammerDone: parsed.tutorial?.hammerDone ?? false },
      };
    }
  } catch {
    /* ignore */
  }
  return {
    currentLevel: 1,
    completions: {},
    hammerStage: 0,
    plaques: [],
    tutorial: { hammerDone: false },
  };
}

export function saveProgress(lang: string, data: Progress): void {
  try {
    localStorage.setItem(key(lang, 'progress'), JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

/**
 * Wipe saved state for a language (progress, plaques, queues) → back to level 1.
 *
 * Scoped to the **active child only** (§2.5): the prefix is namespaced, so a
 * sibling's keys — and the un-adopted legacy keys — are left alone. A bare
 * `ws_<lang>_` sweep here would make `?reset=1` wipe every child on the device.
 */
export function resetProgress(lang: string): void {
  try {
    const prefix = ns(`${LEGACY_PREFIX}${lang}_`);
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    /* ignore */
  }
}

export function getWordQueueForLevel(lang: string, level: number): string[] | null {
  try {
    const raw = localStorage.getItem(key(lang, `queue_${level}`));
    if (raw) return JSON.parse(raw);
  } catch {
    /* ignore */
  }
  return null;
}

export function saveWordQueue(lang: string, level: number, queue: string[]): void {
  try {
    localStorage.setItem(key(lang, `queue_${level}`), JSON.stringify(queue));
  } catch {
    /* ignore */
  }
}

export function clearWordQueue(lang: string, level: number): void {
  try {
    localStorage.removeItem(key(lang, `queue_${level}`));
  } catch {
    /* ignore */
  }
}
