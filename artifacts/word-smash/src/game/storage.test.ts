import { describe, it, expect, beforeEach } from 'vitest';
import {
  getProgress, saveProgress, resetProgress,
  getWordQueueForLevel, saveWordQueue, clearWordQueue,
  initChildStorage, getChildId,
  type Progress,
} from './storage';
import type { WordCompletion } from './types';

const LANG = 'test';

function completion(wordId: string, level: number, playCount = 1): WordCompletion {
  return {
    wordId, display: wordId, units: wordId.split(''),
    ghostDone: level % 2 === 1, noGhostDone: level % 2 === 0,
    highestLevel: level, playCount,
  };
}

beforeEach(() => {
  localStorage.clear();
  initChildStorage(''); // storage holds the active child at module scope
});

describe('progress round-trip (TC-STO-01 / TC-STO-07)', () => {
  it('saveProgress → getProgress returns an equal Progress', () => {
    const p: Progress = {
      currentLevel: 4,
      completions: { cat_L3: completion('cat', 3, 2) },
      hammerStage: 3,
      plaques: [{
        plaqueId: 'plq-cat', wordId: 'cat', display: 'cat', units: ['c', 'a', 't'],
        x: 300, y: 120, zOrder: 5, playCount: 2, highestLevel: 3, levelsPlayed: 1,
      }],
      tutorial: { hammerDone: true },
    };
    saveProgress(LANG, p);
    expect(getProgress(LANG)).toEqual(p);
  });

  it('cold start yields safe defaults', () => {
    expect(getProgress(LANG)).toEqual({
      currentLevel: 1, completions: {}, hammerStage: 0, plaques: [], tutorial: { hammerDone: false },
    });
  });
});

describe('legacy save migration (TC-STO-02)', () => {
  it('collapses multiple plaques per wordId keeping most-recent position and max z-order', () => {
    // F-SAVE-LEGACY: several plaques for "up", no highestLevel/playCount/levelsPlayed
    localStorage.setItem(`ws_${LANG}_progress`, JSON.stringify({
      currentLevel: 3,
      completions: { up_L1: completion('up', 1), up_L2: { ...completion('up', 2, 2), highestLevel: undefined } },
      plaques: [
        { plaqueId: 'old-1', wordId: 'up', display: 'up', units: ['u', 'p'], x: 100, y: 80, zOrder: 1 },
        { plaqueId: 'old-2', wordId: 'up', display: 'up', units: ['u', 'p'], x: 400, y: 90, zOrder: 7 },
        { wordId: 'up', display: 'up', units: ['u', 'p'], x: 250, y: 60, zOrder: 3 },
      ],
    }));
    const p = getProgress(LANG);
    expect(p.plaques).toHaveLength(1);
    const plaque = p.plaques[0];
    // first-seen plaqueId is kept stable; latest entry wins position; max z wins
    expect(plaque.plaqueId).toBe('old-1');
    expect(plaque.x).toBe(250);
    expect(plaque.y).toBe(60);
    expect(plaque.zOrder).toBe(7);
  });
});

describe('migration reconciliation (TC-STO-03)', () => {
  it('derives highestLevel/playCount/levelsPlayed from completions — never blind-defaults to 1', () => {
    localStorage.setItem(`ws_${LANG}_progress`, JSON.stringify({
      currentLevel: 5,
      completions: {
        cat_L3: { wordId: 'cat', display: 'cat', units: ['c', 'a', 't'], ghostDone: true, noGhostDone: false, playCount: 3 },
        cat_L4: { wordId: 'cat', display: 'cat', units: ['c', 'a', 't'], ghostDone: true, noGhostDone: true, playCount: 5 },
      },
      // legacy plaque with none of the new fields
      plaques: [{ plaqueId: 'p', wordId: 'cat', display: 'cat', units: ['c', 'a', 't'], x: 1, y: 2, zOrder: 0 }],
    }));
    const p = getProgress(LANG);
    expect(p.plaques).toHaveLength(1);
    // level parsed from the `${wordId}_L${level}` completion keys
    expect(p.plaques[0].highestLevel).toBe(4);
    expect(p.plaques[0].playCount).toBe(5);
    expect(p.plaques[0].levelsPlayed).toBe(2); // distinct levels: 3 and 4
  });

  it('a never-completed plaque still floors counts at 1', () => {
    localStorage.setItem(`ws_${LANG}_progress`, JSON.stringify({
      currentLevel: 1,
      completions: {},
      plaques: [{ plaqueId: 'p', wordId: 'up', display: 'up', units: ['u', 'p'], x: 1, y: 2, zOrder: 0 }],
    }));
    const p = getProgress(LANG);
    expect(p.plaques[0].highestLevel).toBe(1);
    expect(p.plaques[0].playCount).toBe(1);
    expect(p.plaques[0].levelsPlayed).toBe(1);
  });
});

describe('corrupt saves (TC-STO-05)', () => {
  it('malformed JSON yields safe defaults, no throw', () => {
    localStorage.setItem(`ws_${LANG}_progress`, '{not json!!');
    localStorage.setItem(`ws_${LANG}_queue_2`, '[broken');
    expect(() => getProgress(LANG)).not.toThrow();
    expect(getProgress(LANG).currentLevel).toBe(1);
    expect(getWordQueueForLevel(LANG, 2)).toBeNull();
  });

  it('non-object plaque entries are dropped, not crashed on', () => {
    localStorage.setItem(`ws_${LANG}_progress`, JSON.stringify({
      currentLevel: 2, completions: {}, plaques: [null, 42, { noWordId: true }],
    }));
    expect(getProgress(LANG).plaques).toEqual([]);
  });
});

describe('resetProgress (TC-STO-06)', () => {
  it('removes every ws_<lang>_* key and nothing else', () => {
    saveProgress(LANG, { currentLevel: 7, completions: {}, hammerStage: 6, plaques: [], tutorial: { hammerDone: true } });
    saveWordQueue(LANG, 7, ['cat', 'sun']);
    saveWordQueue(LANG, 3, ['pig']);
    localStorage.setItem('ws_otherlang_progress', '{"currentLevel":9}');
    localStorage.setItem('unrelated', 'keep');
    resetProgress(LANG);
    expect(getProgress(LANG).currentLevel).toBe(1); // back to level 1
    expect(getWordQueueForLevel(LANG, 7)).toBeNull();
    expect(getWordQueueForLevel(LANG, 3)).toBeNull();
    expect(localStorage.getItem('ws_otherlang_progress')).not.toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('keep');
  });
});

describe('word queue persistence (TC-ENG-05 storage half)', () => {
  it('round-trips and clears the per-level queue', () => {
    expect(getWordQueueForLevel(LANG, 4)).toBeNull();
    saveWordQueue(LANG, 4, ['sun', 'cat', 'top']);
    expect(getWordQueueForLevel(LANG, 4)).toEqual(['sun', 'cat', 'top']);
    clearWordQueue(LANG, 4);
    expect(getWordQueueForLevel(LANG, 4)).toBeNull();
  });
});

/**
 * Per-child saved state — third-party-game-spec §2.5, verification block §7e.
 * Up to four children share a device; the container namespaces nothing for us.
 */
describe('per-child storage (TC-STO-08..13)', () => {
  const at = (level: number): Progress => ({
    currentLevel: level, completions: {}, hammerStage: 0, plaques: [],
    tutorial: { hammerDone: false },
  });

  it('TC-STO-08 uses the plain key form when no child id is present', () => {
    initChildStorage('');
    expect(getChildId()).toBe('');
    saveProgress(LANG, at(5));
    expect(localStorage.getItem(`ws_${LANG}_progress`)).not.toBeNull();
    expect(getProgress(LANG).currentLevel).toBe(5);
  });

  it('TC-STO-09 namespaces every learner key as cr:<childId>:<key>', () => {
    initChildStorage('child-A');
    saveProgress(LANG, at(5));
    saveWordQueue(LANG, 5, ['cat']);
    expect(localStorage.getItem(`cr:child-A:ws_${LANG}_progress`)).not.toBeNull();
    expect(localStorage.getItem(`cr:child-A:ws_${LANG}_queue_5`)).not.toBeNull();
    // nothing written to the un-namespaced keys
    expect(localStorage.getItem(`ws_${LANG}_progress`)).toBeNull();
    expect(localStorage.getItem(`ws_${LANG}_queue_5`)).toBeNull();
  });

  it('TC-STO-10 keeps siblings apart: B starts from zero and cannot disturb A', () => {
    initChildStorage('child-A');
    saveProgress(LANG, at(7));
    saveWordQueue(LANG, 7, ['cat', 'sun']);

    initChildStorage('child-B');
    expect(getProgress(LANG).currentLevel).toBe(1); // zero, not A's level 7
    expect(getWordQueueForLevel(LANG, 7)).toBeNull();
    saveProgress(LANG, at(2));

    initChildStorage('child-A');
    expect(getProgress(LANG).currentLevel).toBe(7); // untouched by B
    expect(getWordQueueForLevel(LANG, 7)).toEqual(['cat', 'sun']);
  });

  it('TC-STO-11 adopts legacy saves once, for the legacy owner only', () => {
    // played before §2.5: un-namespaced keys, in two languages
    saveProgress(LANG, at(6));
    saveWordQueue(LANG, 6, ['pig']);
    saveProgress('otherlang', at(4));

    initChildStorage('child-A', true);  // cr_legacy_owner=1
    expect(getProgress(LANG).currentLevel).toBe(6);
    expect(getWordQueueForLevel(LANG, 6)).toEqual(['pig']);
    expect(getProgress('otherlang').currentLevel).toBe(4); // every language, one pass
    expect(localStorage.getItem('cr:legacy_adopted')).toBe('child-A');

    // legacy keys survive — an older build may still read them
    expect(localStorage.getItem(`ws_${LANG}_progress`)).not.toBeNull();

    // a later child never inherits, flag or not
    initChildStorage('child-B', true);
    expect(getProgress(LANG).currentLevel).toBe(1);
    expect(localStorage.getItem('cr:legacy_adopted')).toBe('child-A');
  });

  it('TC-STO-12 does not adopt without the legacy-owner flag', () => {
    saveProgress(LANG, at(6));
    initChildStorage('child-A');
    expect(getProgress(LANG).currentLevel).toBe(1);
    expect(localStorage.getItem('cr:legacy_adopted')).toBeNull();
  });

  it('TC-STO-11 never overwrites a child\'s own save during adoption', () => {
    saveProgress(LANG, at(6));          // legacy
    initChildStorage('child-A');
    saveProgress(LANG, at(9));          // A already has newer progress
    initChildStorage('child-A', true);  // adoption runs now
    expect(getProgress(LANG).currentLevel).toBe(9);
  });

  it('TC-STO-13 resetProgress wipes only the active child', () => {
    initChildStorage('child-A');
    saveProgress(LANG, at(7));
    initChildStorage('child-B');
    saveProgress(LANG, at(3));
    saveWordQueue(LANG, 3, ['sun']);

    resetProgress(LANG);                // B taps ?reset=1
    expect(getProgress(LANG).currentLevel).toBe(1);
    expect(getWordQueueForLevel(LANG, 3)).toBeNull();

    initChildStorage('child-A');
    expect(getProgress(LANG).currentLevel).toBe(7); // sibling untouched
  });

  it('TC-STO-13 resetProgress without a child id leaves namespaced keys alone', () => {
    initChildStorage('child-A');
    saveProgress(LANG, at(7));
    initChildStorage('');
    saveProgress(LANG, at(2));

    resetProgress(LANG);
    expect(getProgress(LANG).currentLevel).toBe(1);
    initChildStorage('child-A');
    expect(getProgress(LANG).currentLevel).toBe(7);
  });
});
