# Bringing Word Smash up to the current container spec

**Status:** Active · **Last updated:** 2026-12-08

Word Smash was built against the consolidated **Third-Party Game Developer
Specification v1.11** (2026-09-29). The container team's own source documents
have moved on since then. This is what changed, what it means for us, and the
order to do it in.

## Which document is current

[`docs/reference/third-party-game-spec.md`](reference/third-party-game-spec.md)
is the **only** container specification this repo carries, and it is now at
**v1.12**. It is the general "how to build a game for the Curious Reader
container, and how to get it into the CMS over MCP" document, written for
external teams.

It began as a consolidation of two of the container team's internal working
documents — a compatibility spec and a data-collection spec. Versions 1.0–1.11
were consolidated from compatibility **v1.4** and data **v1.0**; those have
since moved to **v1.5** (2026-11-16) and **v1.1** (2026-09-24). v1.12 folds
their substantive changes in:

| Source change | Where it now lives in v1.12 |
|---|---|
| Compatibility §2i — `cr_child_id` per-child saved state, *REQUIRED Nov 2026* | **§2.5**, plus the §1 launch-parameter table, §7e and Appendix A 4b |
| Data §7.5 — `summary_data` keyed per (device, child, game, language) | **§6.3** |

The rest of both source documents was either already covered, or specific to the
container team's own projects (FeedTheMonsterJS, CRWebPlayer) and their internal
PRD/DEVSPEC. Those two internal documents are deliberately **not** kept here:
this repository is public, and the consolidated spec is the one written to be
handed out.

---

## Gap 1 — Per-child saved state (`cr_child_id`) · **DONE**

Spec **§2.5**, marked *REQUIRED — November 2026*. Absent from v1.11 entirely
(zero mentions), folded into v1.12, and **now implemented**.

**What the container now does.** Up to four children share one device. The
container appends **`cr_child_id=<id>`** to the launch URL alongside `cr_lang`
and `cr_user_id`. `cr_user_id` still identifies the *device*, unchanged. The
container never touches the game's storage — keeping children apart is the
game's job.

**What we did before this change.** Every key was `ws_<lang>_<suffix>` with no
child component, and [`App.tsx`](../artifacts/word-smash/src/App.tsx) read only
`cr_lang` and `cr_user_id`. Four siblings on one tablet shared one set of
progress, plaques and hammer stage: the second child opened the game already at
level 7 with a wall of someone else's plaques, and the first child's progress was
overwritten as the second played. `resetProgress()` swept the bare `ws_<lang>_`
prefix, so `?reset=1` wiped every sibling at once.

**What §2.5 requires.**

1. Read `cr_child_id` once at startup, before any saved state is read.
2. When present, every piece of *learner* state is stored under
   `cr:<cr_child_id>:<the key used today>`.
3. When absent or empty, behave exactly as now — the same build must keep
   working in older containers and in a browser.
4. Device state stays un-namespaced: asset/cache flags, build/content version
   markers. The rule of thumb is whether a sibling inheriting it would be wrong.
5. One-time legacy adoption: the container sends **`cr_legacy_owner=1`** for
   exactly one child per device. Only then, and only once, copy each legacy key
   to that child's namespaced key **if the namespaced key does not already
   exist**, then record `cr:legacy_adopted` = the child id. Leave the legacy keys
   in place; never read them again while a `cr_child_id` is present.
6. Never delete, list or read another child's keys.
7. Ignore any `cr_*` launch parameter we do not recognise.

Data spec **§5 MUST #9** adds the reporting half: anything derived from saved
state — levels completed, lifetime totals, `replace` values — must come from the
**current child's** namespaced state. The child id does **not** go in the
envelope; the container stamps it.

**What was done.**

- [`storage.ts`](../artifacts/word-smash/src/game/storage.ts) gained an `ns()`
  namespacing step inside its single `key(lang, suffix)` builder, so every
  learner read and write becomes `cr:<childId>:ws_<lang>_<suffix>`. The existing
  `ws_<lang>_*` form is kept as the inner key, and with no child id the key is
  emitted unchanged — older containers, a plain browser and dev keep loading
  existing saves.
- `initChildStorage(childId, legacyOwner)` performs the one-time adoption when
  `cr_legacy_owner=1`, guarded by `cr:legacy_adopted`. Because adoption runs
  once, it enumerates `localStorage` and adopts **every language's** keys in that
  one pass, and it never overwrites a key the child already has.
- `resetProgress()` now sweeps the **namespaced** prefix, so `?reset=1` clears
  only the child who tapped it.
- [`App.tsx`](../artifacts/word-smash/src/App.tsx) reads `cr_child_id` and
  `cr_legacy_owner` from the launch URL and calls `initChildStorage` as the first
  statement of its startup effect — before the reset sweep, before `getProgress`,
  and before `GameScene` can mount.
- Learner versus device state is recorded in DEVSPEC §I.1.2: everything we store
  is learner state, so the module namespaces uniformly. The sole un-namespaced
  key we write is `cr:legacy_adopted`, which describes the device.
- Six new tests (TC-STO-08..13, `storage.test.ts`) cover the §7e checklist:
  plain key form without a child id, namespaced writes with one, sibling
  isolation both ways, adoption once and only with the flag, adoption never
  clobbering an existing save, and child-scoped reset in both directions.
- Reporting needed no change: the child id never goes in the envelope — the
  container stamps it — and everything we derive for `summary_data` comes from
  the reducer, which now reads the current child's state.

**Not covered by automated tests.** The in-container half of §7e — four real
children on one tablet, and the container actually sending `cr_legacy_owner=1`
to the first of them — still wants a manual pass with the container team, since
nothing here can prove what the container sends.

---

## Gap 2 — `summary_data` is already keyed per language · **no work, good news**

Spec **§6.3**, rewritten in v1.12 from data-spec §7.5, documents what the
container actually does with a `summary_data` payload:

> one lifetime-aggregate document per (device, child, game, language): the
> container keys it `<cr_user_id>__<cr_child_id>__<sub_app_id>__<lang>`, taking
> the language from `data.lang` when you send it and otherwise from the active
> content language

This answers **item 3** of
[`CONTAINER_SPEC_FEEDBACK.md`](CONTAINER_SPEC_FEEDBACK.md), where we asked how
`summary_data` behaves for a multi-language install. v1.11 said only "one
lifetime-aggregate document per user per game", which reads as *not*
language-separated. The container in fact keys by child **and** language.

Because PR #3 made us stamp `lang` on **every** payload including
`summary_data`, our aggregates are already separated correctly. Had we not, the
container would have fallen back to the active content language — probably right,
but by luck rather than design.

**Action:** none in code. Feedback item 3 is marked answered, and the misleading
wording is corrected in v1.12 §6.3.

---

## Gap 3 — The rest of our feedback is still open · **no work here**

Items 1, 2 and 4 of [`CONTAINER_SPEC_FEEDBACK.md`](CONTAINER_SPEC_FEEDBACK.md)
are untouched by either update:

| Item | Status in the sources behind v1.12 |
|---|---|
| 1. Rejected envelopes invisible to the game | The container logs invalid payloads to the container App Log (Settings → Developer, "Data Sync Debug"). Better than nothing, but still not visible to a game developer in the field, and the 64 KB cap is still a silent whole-message rejection |
| 2. `sub_app_id` = the game slug | Still "agreed with the Curious Learning data team"; no convention stated |
| 4. No way to express "furthest level reached" | Still only `add` and `replace`. `last_level_number` with `replace` still tracks recency and can go **down** after a reset |

Item 4 is the one worth pressing: a bilingual child's lifetime document now
separates by language, which makes per-language progress *more* meaningful — and
still unanswerable.

---

## Gap 4 — Uploading a new game would fail · **small, not urgent**

Consolidated spec **§8.2** makes `create_engine_slug` a mandatory first step for
a new game. Our uploader goes straight to `list_inventory` → `upload_core_game`.
It has never failed because `wordsmash` was already reserved and initialized.

A genuinely new engine would fail at the first upload. Worth adding
`list_engine_slugs` → `create_engine_slug` to
[`scripts/src/upload-wordsmash.ts`](../scripts/src/upload-wordsmash.ts) before
the next game, not before the next Word Smash release.

---

## Non-gaps, checked

- **`-eng` vs `-core` ZIP token.** §5.1 calls `-core` structural, and our
  packager deliberately ships `wordsmash-eng.zip`. The live CMS manifest shows
  it classified as `"name": "core"`, so the arrangement works. No change.
- **Offline rules** (§2.1–§2.4), **media formats** (§4), **ZIP structure**
  (§5.3), **`cr_event` envelope and collections** (§6.1–§6.3): compared against
  both source documents, no drift. `check-bundle.mjs` already enforces the
  offline rules as a release gate.
- **dotLottie / Rive.** Allowed with conditions; we use neither.

---

## Suggested order

1. ~~**Gap 1**~~ — **done.** One contained change in `storage.ts` plus `App.tsx`,
   tests and the spec chain.
2. **Gap 2** — amend the feedback doc; no code.
3. **Gap 3** — send the feedback doc, which has never gone to the container team.
4. **Gap 4** — before the next *new* game, not before the next release.

**One document, kept current.** v1.12 is our own consolidation, so the container
team should be asked to publish a refreshed consolidated spec of their own — and
to tell us when the internal documents move again. Until they do, re-consolidate
here rather than adding a second document: anyone reading
`third-party-game-spec.md` must see every REQUIRED rule.
