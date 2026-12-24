# Data model

**This describes what is built, not what is proposed.** The client shapes in §1 are the
authoritative TypeScript in `packages/core/src/types.ts`; the tables in §2 are the
accumulated result of `supabase/migrations/`. When this file and either of those disagree,
they are right and this is stale — fix it here.

Read this before writing code that touches a book. Several fields changed meaning after the
prototype (`spice` → `intensity`, `status` → the series' publication status, ownership from
two states to four), and the old names are still the intuitive guess.

The versioned, bibliography-only `IntakeEvidenceRequest` and `IntakeResolution` types in
`packages/core/src/intakeEvidence.ts` are offline review documents, not persisted books or database
patches. They retain per-claim source/locator, scope, lineage, retrieval state and target revision,
and distinguish whole-work, part and edition credits. Their expanded credit roles do not change the
personal `ContributorRole` enum below. The replay tool writes private review artifacts only; Add,
scan, import and shared-catalog writers have not switched over. The transient review also carries a bibliography-free handoff preview: field dispositions, claim references, hold reasons and separate catalog/export/model-input requirements. It neither approves a source nor creates a book patch; the current fingerprint must be rechecked in the saved-edition editor before prepare. See
[`intake-evidence-resolver.md`](../tasks/intake-evidence-resolver.md) for the trust boundary and rollout.
Evidence credits may retain their original `sourceRole` (including an absent or empty label) and
`basis` (`work` or `edition`). Unparsed `creditStatements` stay observations. These optional evidence
fields are not personal contributor roles. The publisher adapter also retains an optional literal
`sourceRoleCode` in transient evidence; it does not extend the persisted edition-credit SQL contract. Parent-work credits cannot certify an edition credit
claim. An editor credit cannot establish creator identity for the roleless intake target; editor-only
collections remain under review, with their credits preserved. The separate administrator-reviewed
edition handoff described below persists supported credits without producing a personal book patch.
Failed observations may carry bounded `withheldCredits` for duplicate normalized credits. These
preserve original labels and ordering for transient review only; they cannot supply identity or
claims, and no personal or shared storage shape changes.
Successful observations may retain a literal `responsibilityStatement` separately from unparsed
`creditStatements`. Either unresolved text adds an identity/claim review hold; matching an ISBN does
not interpret its roles. These optional private evidence fields never enter a personal book patch.

`DocumentEvidencePacket` v1 in `packages/core/src/documentEvidence.ts` is another private offline
review document, not database state. Static page-image hashes, pixel rectangles, raw OCR/manual
lines and append-only transcription corrections remain separate from source permission attestations
and book identity. The local `intake:document` tool stores private immutable revision files outside
Git. Its exact cited title/contributor/ISBN handoff uses the existing resolver with unverified,
review-only source use; it cannot save a catalog or personal book. No image, provider scope, personal
field, reading history or persisted contributor enum is added to the database. See
[`intake-document-evidence.md`](../tasks/intake-document-evidence.md).

---

## 1. Client state

Books, lists and reads come from Supabase through TanStack Query. Only preferences and the
share registry are ambient:

```jsonc
{
  books: [ Book, … ],
  lists: [ List, … ],          // TBRs and collections; one may be priority
  me:    { id, name },         // profile identity (clubs/shares)
  shared:{ lists: [ {code,name,kind} ], clubs: [ {code,name,cover} ] },
  skin:  SkinId,               // one of NINE skins — see below; `mode` is light/dark/system
  goal:  { year, target } | null
}
```

> **There are nine skins, not two themes.** `tryst`, `grimoire`, `aphelion`, `marrow`,
> `umbra`, `folio`, `hearth`, `almanac`, `bloom` (`packages/core/src/skins.ts`). Each carries
> its own token set and its own light/dark pair. "Nocturne / Magnolia Dawn" is prototype-era
> vocabulary and no longer names anything in the code.

### Book

The full shape is `Book` in `packages/core/src/types.ts`, which carries per-field doc
comments. Reproduced here with the parts that most often get guessed wrong called out:

```jsonc
{
  id, corpusWorkId, title,      // stable link to the shared works row
  first, last,                 // primary author, denormalized — mirrors contributors[0]
  contributors: [ { id?, name, role, position } ],   // ordered; role ∈ author | co_author |
                                                     // translator | illustrator | narrator | editor

  // --- series ---
  series,
  position: number | '',       // fractional positions exist (3.5); '' = unset
  seriesCount: number | null,  // null => "length not set" (drives the "None set" filter)
  seriesUserChosen?: boolean,  // compatibility reader-gesture guard; provenance below is richer
  seriesClaim?: {              // current source of the personal series value (including a clear)
    origin: 'unknown' | 'reader' | 'import' | 'enrichment' | 'corpus',
    source?: string, sourceRef?: string,
    confidence?: 'high' | 'medium' | 'low' | 'none',
    at?: string
  },
  status: SeriesStatus,        // the SERIES' publication status — NOT the reader's position:
                               // 'standalone' | 'ongoing' | 'completed' | 'on_hiatus'
                               // | 'cancelled' | 'interconnected_standalone'
                               // | 'interconnected_series'

  // --- taxonomy ---
  genre: string,               // PRIMARY genre, lowercased CORE_GENRES key. Drives the skin,
                               // the adaptive logic, and which subgenre/trope vocabulary the
                               // pickers offer. '' = not chosen — the form prompts, never guesses.
  subgenre: string,            // denormalized FIRST subgenre — kept equal to subgenres[0]
  subgenres: string[],         // multi-select, and NOT scoped to `genre`: storage is a flat
                               // text[] and the picker discloses the other genres' vocabulary
  genres: string[],            // secondary genre tags
  tags: string[],              // legacy free tags (pre-trope-system) — kept for search/fallback

  tropes: [ { id, name, emphasis: 'pinned' | 'present' } ],   // a JOIN, not an array of strings
  tropesSuggestedAt: string | null,                           // last Hardcover descriptor fetch
  moods:  [ { id, name } ],    // reader-assigned. NEVER derived — absence is a valid, quiet
                               // state and is never backfilled with a guess

  intensity: number | null,    // 0..5, null = unset. Was `spice`; the Tryst skin still LABELS
                               // it "Spice", but no other skin does and the field is neutral.

  // --- cover + provenance ---
  cover, coverThumb?,          // full + 720px stored card derivative (grids/spines/shelves)
  coverSource?: string,        // hardcover | google | openlibrary | upload | camera | url
  coverSourceUrl?: string,     // the external URL it was ingested from
  coverUserChosen?: boolean,   // the reader picked it — enrichment NEVER overwrites it
  coverColor?: string,         // dominant hex, extracted at ingest; feeds the spine tint
  coverConfidence?: 'high' | 'medium' | 'low' | 'none',       // enrichment match confidence

  isbn,
  pages: number | null,        // null = UNKNOWN → renders blank, never a fabricated 0
  fave: boolean,

  // --- possession (FIVE independent flags — see below) ---
  ownership: 'owned' | 'unowned',   // do you own a copy? default 'unowned'
  borrowed: boolean,                // have one on loan — independent of ownership
  wishlist: boolean,                // want one — independent of both
  owned: {                     // WHICH formats, for a book in hand
    physical: false | 'paperback' | 'hardcover' | true,
    ebook: boolean,
    audiobook: boolean
  },
  format: string,              // the format most often read (reread default)

  // --- the reader's own record ---
  rating: number,              // 0..5, the READER'S rating. No aggregate exists anywhere.
  readStatus: 'unset' | 'Unread' | 'Reading' | 'Read' | 'DNF',   // 'unset' is the DEFAULT
  source: string,
  pub: { y, m, d },            // any part may be null (flexible precision)
  reads: [ { date, format, rating, notes } ],   // reread log; format read may differ from owned
  plan: { y, m, d },           // any part may be null; no date + a position means "Soon"
  planPosition?: number | null,// queue membership/order; non-null + no date means "Soon"
  planIntention?: string,      // optional private note to the reader's future self
  progress: number,            // 0..100 while Reading
  readingPosition?: number | null,   // manual Reading Now order (spaced numeric)
  readingNowHidden?: boolean,        // hidden from Home's Reading Now; Planner still shows it
  addedTs
}
```

#### Possession is five independent flags

`ownership` answers one question — _do you own a copy_ — and nothing else. Borrowed and
wishlist are **flags beside it, not values inside it**, because they co-occur with ownership
and with each other. `owned` answers _which formats_.

| field                             | meaning                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ownership`                       | `'owned'` = the reader owns a copy; `'unowned'` = they do not. **Default `'unowned'`** — a bare add claims nothing |
| `borrowed`                        | has a copy on loan (library, a friend). **In hand:** carries a format, stays in the default library                |
| `wishlist`                        | wants a copy. An owned book can still be wanted in another edition                                                 |
| `owned.physical`                  | `false` \| `'paperback'` \| `'hardcover'` \| `true` — which physical copy, if any                                  |
| `owned.ebook` / `owned.audiobook` | boolean, same idea                                                                                                 |

**All combinations are legal and the schema constrains none of them.** "Owned in paperback,
borrowed the audio, still want the special edition" is a real reader state.

Two derived helpers, neither of them stored:

- `possessionState(book)` → the one WORD a control or badge shows: `owned` > `borrowed` >
  `wishlist` > `unset`, in that precedence. Lossy by design (an owned-and-wanted book reads
  `owned`); storage keeps both. `possessionPatch(word)` is the inverse a four-state control
  writes — picking a word is exclusive, so it clears the others.
- `isPossessed(book)` = `ownership === 'owned' || borrowed` — **in hand**. This is the gate for
  format detail and the default library.

> **Never infer possession from the `owned` booleans.** `all-false = wishlist` was the pre-#68
> model and has been wrong ever since. A not-in-hand book carries whatever latent format flags
> it happens to have and no surface reads them — `bookOwnedFormats` **suppresses, never clears**,
> so drop → re-acquire loses nothing.
>
> Possession never gates reading history: a book you have read — or abandoned — is in your
> library whatever these flags say.

The **Owned · Physical / Ebook / Audiobook** shelves are _smart shelves_ derived from
`isPossessed` + `owned`, not manual lists. Ownership is independent of `reads[].format` — you
can read a borrowed copy you don't own.

#### Library scope: two predicates that disagree on DNF, deliberately

- `isBookRead(b)` — `readStatus === 'Read'` or any logged read. Feeds series progress, the taste
  profile, stats and the matcher. **DNF is not read**, and must stay that way: an abandoned book
  would otherwise overstate a series' completion and teach the recommender from a bail-out.
- `hasReadingHistory(b)` — `isBookRead(b) || readStatus === 'DNF'`. Feeds **visibility only**.
- `inDefaultLibrary(b)` = `isPossessed(b) || hasReadingHistory(b)`.

A DNF book you never owned used to be invisible: not in hand, not read, so outside the default
scope and reachable only through the wishlist chip — a book the reader definitely handled, hidden
by a predicate meant to hide books they had not.

#### Ratings

`rating` (the prototype called it `myRating`) is the reader's own, alongside per-read
ratings in `reads[]`. **Never compute or display an average.** `reviews` are individual
entries from other readers, surfaced only when the reader opts to look, and shown as a list
of distinct voices — never reduced to a headline number. There is no aggregate column
anywhere in the schema, by design.

### List (TBR or collection)

```jsonc
{ id, name, priority?: bool, ids: [ bookId, … ] }
```

### Shared lists (looked up by a share code)

```jsonc
// shared list / book-club TBR
{ type:"list", kind:"list"|"clubtbr", name, items:[{id,title,author,cover,by}], updatedAt }

```

---

## 2. Relational schema

Postgres, row-level security scoped to the authenticated user on every user-owned table.
Column lists below are indicative of shape; `supabase/migrations/` is authoritative.

```sql
profiles            (id pk = auth user, display_name, created_at,
                     skin text not null default 'tryst',     -- one of the nine
                     mode text not null default 'system',    -- light | dark | system
                     goal_year, goal_target,
                     adaptive_skin jsonb, adaptive_pending jsonb,
                     adaptive_dismissed jsonb, adaptive_locked bool,
                     auto_merge_duplicates bool not null default true,
                     default_store_id, default_store_name, default_store_website,
                     arrangement jsonb not null,          -- versioned priority nav + Home modules
                     show_reading_tips bool not null default true)

books               (id pk, owner_id fk→profiles, corpus_work_id fk→works not null, title,
                     author_first, author_last, authors_display,
                     series, position numeric, series_count smallint,
                     series_user_chosen boolean, series_claim jsonb not null,
                                          -- current field provenance; old rows are origin=unknown
                     status text,          -- books_status_check: the 7 SeriesStatus values
                     genre text not null default 'romance',
                     subgenre text, subgenres text[] not null default '{}',
                     genres text[], tags text[],      -- `tags` was renamed FROM `tropes`
                     intensity smallint,              -- renamed FROM `spice`
                     cover_url, cover_thumb_url, cover_source, cover_source_url,
                     cover_user_chosen bool not null default false,
                     cover_color, cover_confidence,
                     isbn, pages integer,             -- books_pages_check: null or 1..20000
                     fave bool,
                     ownership text not null default 'unowned',
                                          -- books_ownership_check: owned|unowned
                     borrowed boolean not null default false,
                     wishlist boolean not null default false,
                     owned_physical text, -- null | 'paperback' | 'hardcover' | 'yes'
                     owned_ebook bool, owned_audiobook bool,
                     format, rating numeric(2,1),
                     read_status text not null default 'unset',
                                          -- books_read_status_check: unset|Unread|Reading|Read|DNF
                     source, pub_y, pub_m, pub_d,     -- flexible precision; m/d range-checked
                     plan_y, plan_m, plan_d, plan_position numeric,
                     plan_intention text not null default '', progress smallint,
                     reading_position numeric, reading_now_hidden bool,
                     enriched_at, tropes_suggested_at,
                     added_at, updated_at,
                     removed_at, removed_by)          -- soft personal-library removal
                     -- corpus_work_id is immutable to authenticated owner updates; insert and
                     -- server rebind resolve one unique ISBN or Unicode title/full-author match
                     -- NOTE: no aggregate_rating column, and there will not be one.

-- contributors: ordered, multi-role. `books.author_first/last` stay as the denormalized primary.
authors             (id pk, owner_id fk, name, name_key, created_at,
                     unique (owner_id, name_key))     -- name_key matches core normalizeName
book_authors        (book_id fk, author_id fk, owner_id fk, position int, role text,
                     primary key (book_id, author_id, role))

-- tropes: a curated join with EMPHASIS, plus a suggestion inbox. Not a text[].
tropes              (id pk, owner_id fk null → canonical, canonical_id fk, name, aliases text[],
                     facet text,          -- dynamics|plot|characters|setting_world|vibe
                     genre_affinity text[],   -- an ORDERING HINT, never a gate
                     created_at)
book_tropes         (book_id fk, trope_id fk, owner_id fk,
                     emphasis text not null default 'present',   -- 'pinned' | 'present'
                     added_at, primary key (book_id, trope_id))
work_tropes         (work_id fk, trope_id fk, added_by fk, source_scope,
                     added_at, primary key (work_id, trope_id))
                     -- canonical, additive corpus associations. An administrator's new personal
                     -- or household assignment promotes here; deleting the scoped assignment does
                     -- not retract the accepted corpus fact. `vote` is reserved for the separately
                     -- designed three-reader authorization mechanism.
trope_suggestions   (book_id fk, trope_id fk, owner_id fk, source, state 'open'|'dismissed',
                     created_at, primary key (book_id, trope_id))

-- moods: reader-assigned only. Nothing derives or backfills these.
moods               (id pk, owner_id fk null → canonical, canonical_id fk, name, created_at)
book_moods          (book_id fk, mood_id fk, owner_id fk, added_at,
                     primary key (book_id, mood_id))

reads               (id pk, book_id fk, owner_id fk, read_on date, format, rating, notes,
                     created_at)          -- the reread log
reviews             (id pk, work_key text, reviewer_id fk, reviewer_name, rating, body,
                     created_at, unique (work_key, reviewer_id))
                     -- keyed by WORK, not book_id: reviews are cross-library, readable by all
                     -- authenticated users, writable only by their author. Never averaged.

-- series: a first-class record with an ordered entry list that may contain GHOSTS
-- (a slot for a book the reader doesn't own yet).
series              (id pk, owner_id fk, name, status, source 'manual'|'hardcover',
                     source_ref, refreshed_at, archived_at, created_at,
                     unique (owner_id, name))
series_entries      (id pk, series_id fk, owner_id fk,
                     position numeric,      -- canonical volume number, e.g. 3.5
                     sort_order numeric,    -- private reader shelf order; never displayed as volume
                     sort_user_edited bool,
                     label,
                     title, author,       -- ghost display fields; a linked entry renders the book
                     book_id fk null, source, user_edited bool,
                     is_primary bool,
                     archive_primary_intent bool,
                     membership_claim jsonb, -- unknown|reader|import|enrichment|corpus
                     position_claim jsonb,   -- independent provenance for the canonical volume
                     removed_at timestamptz,      -- SOFT-DELETE TOMBSTONE — see below
                     created_at)

`series` + `series_entries` are the personal membership authority. A book may have several live
entries in different series, but exactly one may be `is_primary`; that entry projects its series
name, position, and series length back to `books.series/position/series_count` for legacy consumers.
A secondary membership never changes those scalar fields. Existing pre-Phase-2B entries default to
`is_primary=false` with both claims `origin=unknown` and stay excluded from progress/gaps until an
explicit review. Trusted forward Add/import/corpus claims and high-confidence enrichment claims
materialize transactionally; opening a series page performs no write. Membership provenance and
position provenance are separate because knowing that a book belongs does not prove its number.
`sort_order` is a third, private fact: moving a title earlier or later changes only the shelf order,
never `position` or `books.position`. The interface can therefore render an item as fourth in the
reading order while retaining its canonical volume number 3.5. Midpoint decimals used to persist a
drag are implementation details and are never presented to the reader.
User-facing series deletion is a reversible archive: `series.archived_at` hides the series and all
of its entries from ordinary authenticated reads without deleting the series, books, reading
history, live slots, ghosts, or removal tombstones. `archive_primary_intent` remembers the exact
memberships whose compatibility projection was suspended. Restore promotes one only when the book
has no newer active primary choice; otherwise that restored membership remains secondary.

lists               (id pk, owner_id fk, name, kind 'tbr'|'collection', is_priority bool,
                     sort_order numeric, description, created_at)
list_items          (list_id fk, book_id fk, owner_id fk, position, added_at,
                     primary key (list_id, book_id))

### The nullable-ordering class — CLOSED, three of three (2026-08-20)

**The pattern: a nullable ordering column, no default, read without a tiebreak.** One grep found
three instances and **two were shipping defects**, which is why the pattern is named here rather
than left as three fixes.

| column | what it turned out to be | closed by |
| --- | --- | --- |
| `lists.sort_order` | **real, data loss** — a backup restore wrote NULL for every shelf, destroying the reader's manual arrangement in the one operation whose purpose is destroying nothing | #294 |
| `reads.read_on` | **real, nondeterminism** — ties produced an unstable per-format rating under the audiobook-vs-print surface; the "dated beats undated" rule was holding by accident | #296 |
| `list_items.position` | **real but narrow, display instability** — three ordinary write paths (add-one, bulk-add, CSV import) left NULL, so an imported shelf collapsed to one sort key and reshuffled between fetches. No data loss: restore already preserved positions | this entry's PR |

**What generalises, for the next reader.** A nullable ordering column is only safe if BOTH halves
hold: every write path sets it (one shared helper, not a per-site re-implementation — see
`nextListSortOrderFor` / `nextItemPositionFor`), and the read is a TOTAL order (`series.ts`'s
entries query is the reference: value, then a meaningful tiebreak, then an identity tiebreak).
Client-side sorting is fine; a client-side sort over an unordered fetch is not, because
`Array.prototype.sort` is stable and therefore faithfully preserves arbitrary input order.

**Pick the tiebreak for meaning, not convenience.** `list_items` already carried
`added_at NOT NULL DEFAULT now()`, so its unpositioned rows order as "the order you added them"
rather than by a random uuid — same determinism, an order a reader can actually recognise. Check
for such a column before reaching for the primary key.

**No migration in any of the three.** Existing NULLs are made deterministic at READ time; a
`NOT NULL` backfill stays a separate decision, and #294's step-4 reasoning (enumerate every write
path first) is the precedent.

**Breaking ties totally is one of TWO correct answers — the other is preventing them.** This repo
already does both: `series_entries_position_uidx` (`20260816010000`) is a partial unique index on
`(series_id, position) where removed_at is null`, over a `position numeric NOT NULL` column — so a
live-position tie is IMPOSSIBLE at write time rather than resolved at read time (verified against
the migration and `20260716010000`'s column definition before citing it here). Roughly when each
fits: **prevention** where the column is authoritative and every write goes through controlled
paths (series positions: NOT NULL, RPC-managed, and a collision is a data defect worth rejecting);
**total ordering at read** where NULLs are legitimate values the read has to cope with
(`read_on` — an undated read is real data; `sort_order`/`position` pre-backfill).

**Nullability is the discriminator, not a circumstance — check it and the answer follows.**
Postgres treats NULLs as DISTINCT in a unique index, so a constraint on a nullable column has
nothing to grip: verified on this project's server (PostgreSQL 17.6, config pins major 17), a
plain `UNIQUE (parent, pos)` accepted three `(1, NULL)` rows without complaint. So: column is
`NOT NULL` → prevention is available (that NOT NULL on `series_entries.position` is what makes
`series_position_uidx` bite); NULLs are legitimate data → only total read ordering works, because
no ordinary constraint can reach the NULLs — and a read-side tiebreak, conversely, cannot stop two
writers committing the same value. The class's own three members are the evidence: all three were
NULLABLE ordering columns, which is exactly why prevention was never on the table for any of them.
One closure so the third shape isn't proposed later: PostgreSQL 15+'s `UNIQUE NULLS NOT DISTINCT`
CAN constrain NULL ties (verified here too — it rejected a second `(1, NULL)` row), and that is
precisely why it does not fit ordering columns: it permits exactly ONE unpositioned row per
parent, and "not yet positioned" is a state many rows legitimately share at once (#298's bulk-add
and CSV import wrote whole batches of them).

households           (id pk, name, created_at, updated_at)
household_members    (household_id fk, user_id fk unique, role 'owner'|'member',
                     allow_member_library_adds boolean default false, joined_at,
                     primary key (household_id, user_id))
household_works      (household_id fk, work_id fk→works, added_by, inclusion_source,
                     added_at, removed_at, removed_by,
                     primary key (household_id, work_id))
household_book_shares(book_id fk→books, household_id fk, work_id fk, shared_by, shared_at,
                     removed_at, removed_by)          -- per-person borrowed checkbox source
household_work_enrichment
                    (household_id, work_id, tags text[], tropes jsonb, bibliography jsonb, updated_by, updated_at,
                     primary key (household_id, work_id))

works                (id pk, work_key unique, work_id, title, contributors jsonb, author_text,
                     series/position/count/status, series_check_state/checked_at/source,
                     series_check_evidence jsonb, series_check_reason, pages, publication date,
                     publisher, language, description, edition_ids text[],
                     cover_url/source/source_url/color/confidence, cover_options jsonb,
                     genre, subgenre, genres text[], subgenres text[], tags text[], isbns text[],
                     metadata_provenance jsonb, enrichment_confidence, enriched_at,
                     metadata_status, creation_source, created_by, created_at, updated_at)
                     -- work_key preserves Unicode letters/numbers after NFKD + mark removal;
                     -- creation_source may be reconciliation for an ambiguous safe refusal;
                     -- canonical ISBN-13 assignments serialize in sorted advisory-lock order
work_metadata_edits  (id pk, work_id fk, editor_id, previous_value jsonb, next_value jsonb,
                     created_at)                      -- append-only corpus edit audit
work_series_suggestions
                    (id pk, work_id fk, proposed_series/position/count, source/source_ref,
                     identity_confidence, membership confidence, evidence jsonb, reason,
                     status, checked/review fields)
                     -- singleton/conflicting relational evidence waits for an administrator
corpus_series       (id pk, name/name_key, creator_key, status, declared_count,
                     catalog_state, evidence jsonb, revision, reviewed_by,
                     archived_at, merged_into, timestamps)
corpus_series_names (id pk, series_id fk, name/name_key, creator_key,
                     kind canonical|alias, source/source_ref, created_at)
corpus_series_sources
                    (id pk, series_id fk, source/source_ref unique, evidence, observed_at)
corpus_series_entries
                    (id pk, series_id fk, work_id fk null, position, label, title/author_text,
                     is_primary, archive_primary_intent, membership_claim, position_claim,
                     evidence, source/source_ref, removed_at, timestamps)
                     -- unbound slots retain known books not yet represented by a corpus work
corpus_series_edits (id pk, series_id/editor_id fk null, action,
                     previous_value/next_value jsonb, created_at)
                     -- append-only administrator and synchronization audit
corpus_metadata_reviews
                    (work_id pk fk→works, fingerprint, revision, state open|deferred|reviewed,
                     note, source_url, reviewed_by fk→profiles null, reviewed_at)
corpus_metadata_review_events
                    (id pk, work_id fk→works restrict, action, previous_value/next_value jsonb,
                     editor_id fk→profiles null, created_at)
                     -- administrator-only assessments; never personal backup/offline state
corpus_metadata_evidence_reviews
                    (id pk, work_id fk→works restrict, edition_id fk→corpus_editions restrict null,
                     reviewer_id fk→profiles set null, expected_fingerprint, draft jsonb,
                     previous_value jsonb, applied_at)
                     -- collective immutable applied fact/source-use receipt; admin RPCs only;
                     -- excluded from reader backup/restore and offline caches
corpus_admins        (user_id pk fk→profiles, granted_at, granted_by fk→profiles)
                     -- service-managed authorization; never restored from a reader backup
corpus_cover_recovery_marks
                    (book_id pk fk→books, source_fingerprint, succeeded, error_message,
                     retry_after, attempt_count, recovered_by fk→profiles, recovered_at)
                     -- internal resumability state; API roles have no direct table access
corpus_sweep_runs    (id pk, requested_by/issuer, purpose corpus_sweep|series_recovery,
                     workflow/checkpoint state, aggregate progress, timestamps)
corpus_sweep_run_items
                    (run_id/work_id pk, ordinal, status/stage, source/reset fingerprints,
                     outcome/error, timestamps)
                     -- administrators may read aggregate runs; only the workflow service can
                     -- read or advance per-work checkpoints. Historical recovery stores only
                     -- the count and hash of its private 23-work exclusion manifest.

clubs               (id pk, title, author, cover_url,
                     unit_type 'chapter'|'page'|'percent', unit_count, unit_label,
                     created_by fk, created_at)
club_members        (club_id fk, user_id fk, display_name, progress int, joined_at,
                     primary key (club_id, user_id))
club_comments       (id pk, club_id fk, user_id fk, unit int, body, created_at)

shared_docs         (key text pk, value jsonb, updated_at)   -- legacy shared document;
                     -- access contract and revision limitations: see SHARING.md
shared_refs         (owner_id fk, code, kind 'list'|'clubtbr', name, created_at,
                     primary key (owner_id, code))           -- a reader's joined codes
```

Also present, supporting features rather than the core library: `book_embeddings` and
`match_feedback` (taste/semantic search, pgvector), `enrichment_cache` / `cover_cache` /
`geo_cache` / `releases_cache`, `rate_limits`, `content_reports`, `merge_verdicts`,
`author_follows`.

`reading_orders` / `reading_order_items` are **not present**. They were dropped by
`20260730010000_drop_reading_orders.sql` after their product surface was retired. Proposed
connected-series universes are documented separately in `docs/decisions/0007-series-universes.md`;
they are not part of the built schema described here.

**Personal, household, and corpus membership are independent.** `books` is owner-only reader state;
`household_works` is collective membership; `works` is shared catalog identity. Owned personal
copies ensure household membership. Borrowed copies create a per-book share only after the reader
checks the household control. Wishlist and reading state never create household membership.

`household_library_works()` retains its compatibility response with one curated row per work plus only active possession/copy
attribution. It deliberately omits ratings, favourites, read state/logs, notes, intensity/darkness,
plans/progress, wishlist, moods, and lists. Household tags/tropes live in the household overlay;
corpus changes retain their separate authorized, attributable correction path. Routine personal
bibliography edits update only the household overlay described below.
An eligible copy's personal cover URL, thumbnail, and color are included inside that copy's
already-authorized owner projection; its original source URL stays private. A reader may see their
own personal URL, but a peer receives only a real project-hosted `u/{owner}/{book}/` object or an
exact allowlisted Google Books display URL. An arbitrary member-controlled hotlink never crosses
the household response boundary. The client renders the canonical corpus cover first, then the
current reader's eligible copy, then the first eligible household copy. This is a display fallback
only: it never becomes canonical merely because a household member viewed it.
An owned row is visible as a copy; a borrowed row is visible only when an active
`household_book_shares` row exists for that exact book, work, and household. A different copy that
admits the same work cannot reveal it. The legacy `household_library_books()` compatibility RPC uses
those same sources and returns its retained `wishlist` field as false.

`household_library_works_v2()` overlays the allowlisted household bibliography on that authorized
response. The reader loads that projection through `household_library_book_rows(p_household)`,
ordered by work ID and paged against an exact count. New owned intake, explicit personal-to-household Add and subsequent saved bibliography
edits synchronize title/contributor display, series tuple, genres/subgenres, ISBN and publication
date. Initial unknowns preserve shared values; later deliberate changes/clears travel field-by-field,
with series/date as complete groups. The overlay remains household-local and never certifies the
corpus or alters another reader's personal book. `corpus_bibliography` retains the original catalog
projection for the separate authorized corpus editor. The internal synchronizer locks the personal
book before membership/household, rechecks live membership, and is not callable by API roles.
No historical bibliography is published by deploying the migration. Copy covers retain the existing
trusted-host display boundary; notes, ratings, progress and private inventory stay outside this overlay.

Migration deployment does not synthesize `household_work_enrichment` from historical personal tags
or tropes. Historical sharing is an owner-approved, target-scoped reconciliation data fix after an
inventory and dry run. Neither automatic owned inclusion nor the borrowed-share checkbox publishes
pre-existing annotations. New edits made after household inclusion synchronize field-by-field: a
personal tag edit replaces household tags only, and a personal trope edit replaces household tropes
only. Each preserves the sibling household field, serializes with unlink, and rechecks the exact
owner membership, personal work link, exact-copy eligibility, and active household work while
holding both the personal-book and household locks. An owned copy is eligible automatically; a
borrowed copy is eligible only through an active share for that exact book, work, and household.
`book_tropes` INSERT/UPDATE authorization also requires the referenced trope to be canonical or
owned by the acting reader. Definer snapshots independently require both a join `owner_id` matching
the personal book owner and a canonical-or-same-owner referenced trope, so either shape of malformed
legacy cross-owner row remains private. The trigger captures the expected corpus binding before
waiting on any personal-book lock; a moved join captures both bindings and prelocks both books in
UUID order before either household lock, then refreshes the source before the destination so a
duplicate-copy destination is the final semantic snapshot. A concurrent server rebind therefore
suppresses the stale household side effect without discarding the personal edit, and opposite
book/household lock order cannot form a moved-join deadlock.
Backup restore stages every restored book as unowned, replays historical personal tropes, and only
then restores owned state in sequential batches of at most 100 UUIDs, so replay does not masquerade
as new household-sharing consent and large libraries do not exceed gateway request-line limits.

Canonical ISBN resolution acquires transaction advisory locks for every normalized ISBN-13 in
deduplicated sorted order before counting candidates or inserting a work. Concurrent first-time adds
therefore reuse one corpus work even when their title keys differ, and multi-ISBN writers cannot form
opposite-order deadlocks. The same boundary rejects future cross-work ISBN collisions from direct
corpus writes. Duplicate ISBN ownership that predates the boundary is not rewritten: personal adds
against that ambiguous data still receive a reconciliation work instead of an arbitrary match.

Corpus cover publication reuses the existing cover ingestion boundary: a newly shared personal
candidate must have the reviewed `url`/optional `source`/optional `sourceUrl` shape, resolve to the
project origin derived from the signed JWT issuer, and correspond to a real `covers` object under
`u/{owner}/{book}/`. That candidate may temporarily seed a missing canonical cover, but it is not
the durable owner of shared artwork. The administrator corpus sweep re-ingests the exact selected
image under `w/{work}/`, and only a real object on that path (or an allowlisted Google Books
display-only URL) is accepted by the corpus completion RPC. Request Host headers are never trusted.
Source preservation is a durable queue rather than one unbounded preflight:
`admin_recover_corpus_cover_batch` handles at most 25 changed personal or eligible household
sources, and `corpus_cover_recovery_marks` stores the objective/cover fingerprint and outcome.
Successful fingerprints are idempotent. A failed fingerprint is deferred for 15 minutes so later
sources continue, while any source change retries immediately. The client interleaves one recovery
batch with each metadata/series group, re-reads that group before classification, and continues
classification when recovery is temporarily unavailable.
Existing curated external options may be retained or selected, but arbitrary new remote URLs cannot
be introduced by `edit_corpus_work_metadata`. Routine edits to an active personal row remain
personal and never publish a corpus cover implicitly. A corpus administrator may explicitly turn on
the review switch for their own hosted or allowlisted Google cover. That authenticated action is
the narrow exception: the RPC binds the gesture to the exact work ID and cover URL displayed in the
browser, rechecks both after locking the personal book, appends an audited corpus option, and fills
the canonical cover only when none exists. A changed binding or cover is refused and must be
reviewed again from fresh state. A valid personal ISBN does not have to be present in the linked
work's `isbns` array before review: the ISBN advisory lock plus the unique binding resolver still
refuse an ISBN claimed by another work and any ambiguous title/full-author fallback, while allowing
an unclaimed edition ISBN under one unique linked work. The switch is unavailable when
accepted-option state cannot be loaded and is otherwise off until the action succeeds. Accepted option URLs stay additive across
authenticated metadata edits while a future reviewer-quorum model is designed; only deliberate
service-role maintenance can remove one. Review never replaces an established default, and an
ordinary reader's personal cover never crosses that corpus boundary. The existing fill-only preservation invoked
before personal removal, merge deletion, or account deletion may still populate objective corpus
gaps so the final source is not lost, but series/position/count are excluded because a personal
label is not relational membership evidence. `COVER_PUBLIC_URL` must remain unset or use that same origin; a
different CDN origin is safely rejected until it has an explicit database-controlled trust
configuration. Membership and work eligibility are rechecked after the row locks in every
household/corpus mutation so a concurrent unlink wins in the safe direction.
Personal removal is a soft archive and cannot remove the household or corpus row. Household removal
cannot remove personal or corpus rows and is refused while any active owned personal copy requires
membership. The legacy `household_library_books()` RPC remains only for staged-deploy compatibility.

An existing corpus work can be added directly to `household_works` without creating a personal
`books` row. An active member may create a missing attributed provisional `works` row, matching the
authority already available through a personal Add; ambiguous ISBN or title/full-author identity is
refused. An allowlisted Google result may be retained as a display-only cover at creation. A
Hardcover result is stored only after the existing ingestion boundary creates a corpus-owned
`w/{work}/` object, and that path is limited to a household owner or corpus administrator for the
exact work. Editing an existing corpus work remains limited to the same roles; the editor may select
an already-reviewed cover option. Routine non-series corpus edits do not rewrite linked personal
rows. A personal owner may explicitly call `adopt_corpus_work_metadata` to copy genre, cover,
publication details, and deliberately replace a personal series choice with the shared series;
title/contributors, ISBN, possession, reading state, rating, and private annotations remain
untouched.

**Series classification is corpus-first and evidence-bearing.** A generic search document's series
label is only a candidate; it cannot write `works.series` or a personal membership. The classifier
must find the exact title/author inside a provider's series relationship and records identity and
membership confidence separately. Multi-book/later-position relational context may fill a blank;
singletons and cross-source conflicts enter `work_series_suggestions`. A source outage stays
`unresolved`, and a matched record with no label stays a dated `no_series` observation rather than
becoming a permanent standalone claim. Fantastic Fiction evidence is limited to membership, series,
order, source URL, and observation time and is never sufficient for automatic promotion.

**Canonical shared series are relational and separate from personal series.** `corpus_series` owns
the reviewed identity, aliases, provider ids, status, declared length, and revision;
`corpus_series_entries` owns shared order and may link a `works` row or retain an unbound known-book
slot. Provider identity wins over text matching. Name plus creator is a fallback only when it
resolves to one active catalog record, so homonymous series are not guessed together. Only reviewed
`found`/`review` work tuples seed the initial graph; unknown legacy strings do not. Signed-in readers
may browse active catalog rows but cannot write them directly. Corpus administrators rename, merge,
archive/restore, and maintain order through revision-checked RPCs; every decision is appended to
`corpus_series_edits`. Archive and slot removal are tombstones, not destructive deletion.

Pending review is not shared membership authority. It preserves an existing graph unchanged but
cannot create, promote, revive, or refresh one from a candidate label. Dismissal without an active
primary graph anchor leaves the old label unresolved; dismissal with an existing anchor retains it
without copying rejected evidence into the graph. Explicit acceptance still publishes the reviewed
relationship and reconciles eligible personal defaults. A candidate book locator cannot supply a
provider series identity. See `../tasks/series-review-trust.md`.

The corpus-shadow cleanup may also review a historical compatibility label that has no active graph
entry. Its frozen baseline records `currentOrigin=projection`, and staging uses the projection-only
RPC; it must not create a graph row merely to make removal possible. Acceptance rechecks the exact
scalar tuple, catalog fingerprint, review revision, and continued absence of any active graph
membership before clearing the shared projection. Eligible corpus-derived personal defaults follow
that correction, while reader- and import-chosen series remain unchanged.
Removal-review rows may preserve a legacy position such as `0` solely so that revision-checked
acceptance can compare the frozen tuple byte-for-byte. New `set` proposals still require a positive
position; staging a removal does not legitimize or publish the historical value.

Existing-slot order reviews use `review_corpus_series_entry_order`: changed or cleared positions
require an HTTPS source page and explanation, with the current series revision. The position claim
is separate from membership provenance. The explanation lives only in administrator-readable
`corpus_series_edits.next_value.orderReview`, never in shared entries or the offline cache. The
editor shows the last cited review's position beside the current position; it does not imply that
a historical citation verifies a later change. A link is recorded, not fetched or automatically
qualified as authoritative. Linked title/author cannot change through this RPC; unbound slots retain
their existing title/author editing. New-slot creation continues through the existing save RPC.

`works.series/position/series_count/status` remains the compatibility projection for household
surfaces and automatic personal defaults. A catalog change goes through that projection rather than
writing personal tables directly. Consequently, an eligible `unknown`/`enrichment`/`corpus` default
may follow a correction, while reader and CSV-import memberships remain unchanged. Personal
`series`/`series_entries` and private Pro universe links remain reader-authored overlays.

When canonical series/position/count changes, household views receive it directly from `works` and
eligible active personal rows receive it as an `origin=corpus` default. Only rows whose current
origin is `unknown`, `enrichment`, or `corpus` and whose reader-choice guard is false are eligible;
reader and CSV-import choices remain private authority. Conflicting old automatic structured entries
are tombstoned before the trusted corpus membership materializes. An authorized shared editor's
direct change becomes high-confidence manual corpus evidence and seeds through the same default
path. A later high-confidence confirmation of the same canonical tuple replays this default path so
an eligible legacy personal scalar cannot remain detached from structured membership. It does not
overwrite personal reader/import choices.

Every Add and import surface names its destination. For a linked member the default is the reader's
personal library plus the household catalog; personal-only and household-only remain explicit
choices. Imports publish their resolved personal book IDs to the household in one checked batch and
never infer publication from wishlist or reading state. A member may separately opt in through
`allow_member_library_adds` to let peers add a corpus work to their personal library. That delegated
RPC requires both accounts in the same household and an active household work, and creates only a
neutral bibliographic personal row: unowned, not borrowed, not wishlisted, unread state unset, with
no rating, favourite, intensity/darkness, plan, progress, tags, tropes, moods, or private notes. The
recipient can revoke permission at any time; the permission setter can update only the caller's own
membership row.

Membership linking/unlinking remains service-role, owner-run, dry-run-first operation through
`link_household` and `unlink_household_member`. Runtime client mutations use narrow authenticated
RPCs with no direct table grants. The one-off household CSV reconciliation additionally requires an
exact complete-roster match. Its write-mode rollback artifact is captured in one `REPEATABLE
READ`/`READ ONLY` database snapshot, including deterministic fingerprints of every reviewed account book
row and household-work membership row; the mutation rechecks that fence under its normal serialization
locks and refuses any intervening reader edit, book insertion, household change, or unreviewed
member rather than applying a stale plan. Every book insert first shares a transaction-scoped,
per-owner advisory fence before taking ISBN/work locks. Reconciliation exclusively locks the two
reviewed owner fences in UUID order before any book row, so an earlier insert becomes visible and
invalidates the snapshot while a later insert waits until the reviewed transaction commits.

### Notes

- **`profiles` rows are created by a trigger, not by the app.** `on_auth_user_created` fires
  `after insert on auth.users` and inserts the profile, `security definer` so it writes
  regardless of the caller's role; `display_name` defaults to the `display_name` user-metadata
  key, falling back to the local part of the email
  (`supabase/migrations/20260624010100_profiles_trigger.sql`). Two consequences worth knowing:
  no client code should ever insert a profile — signing up is enough, and an explicit insert
  hits a `profiles_pkey` duplicate-key error; and the whole `auth.users → profiles → …` cascade
  chain exists from the first moment a user exists, which is what makes account deletion
  complete (see below).
- **Account deletion is one `delete from auth.users`, and everything else cascades.** The
  `delete-account` edge function deletes the caller's auth record; every user-owned table
  reaches `auth.users` through `ON DELETE CASCADE`, directly or via `profiles`. Verified
  against a live database, not just read off the migrations. Canonical (`owner_id is null`)
  `tropes`/`moods` rows correctly survive — they are shared vocabulary, not the reader's.
  `apps/web/src/data/ownedTables.test.ts` parses these migrations and fails if any owner-scoped
  table lacks a cascade path, so the property cannot quietly lapse.
  Household membership follows the same cascade. The collective `households` row has no creator
  FK; deleting the account that first linked it therefore does not destroy the remaining members'
  relationship.
- **`series_entries.removed_at` is a tombstone, not a delete.** Removing a book from a series
  soft-deletes the entry (`removed_at = now()`, `book_id = null`, `is_primary = false`,
  `user_edited = true`) rather
  than dropping the row, so a later Hardcover refresh cannot resurrect a slot the reader
  deliberately removed. Every live-entry query filters `removed_at is null` (partial index
  `series_entries_live_idx`).
- **Removal respects primary vs. secondary membership.** Removing a secondary tombstones only that
  membership. Removing or clearing the primary also clears the scalar compatibility tuple and does
  not silently promote an arbitrary remaining secondary; selecting another primary is an explicit
  reader action.
  See `docs/decisions/0004-series-removal-semantics.md`.
- **The application removes a series by archiving it, not by deleting it.**
  `archive_personal_series` preserves every child row and suspends its primary projections;
  `restore_personal_series` restores saved primary intent only where no newer primary exists.
  Ordinary RLS-backed series reads exclude archived parents and their entries.
  `list_archived_personal_series` is the explicit owner-scoped recovery read. The separate merge
  path may still retire its loser only after re-parenting every live, ghost, and tombstone entry.
- `series_count IS NULL` drives the **"None set"** filter ("what needs completing").
- `pub_y/m/d` keep flexible publish-date precision; `pub_m`/`pub_d` are range-checked in the
  DB and parsed through `parseNumericField` in the client, so a bad value is refused in the
  form rather than rejected by Postgres.
- The journal's **Log a read** adds a completed read and optionally changes its owner's current
  book status in one transaction through `log_personal_read`. A draft read UUID protects retries
  after a lost reply. A status change compares the status and progress seen when the form opened.
  Adding a past read or editing an existing entry changes only the log.
- The reread log stays a child table, so "books read with vs. without rereads" is a
  `COUNT(DISTINCT book_id)` vs `COUNT(*)` over `reads` in a date range.
- Genres/tags stayed `text[]` with GIN indexes (the "simpler" option). **Tropes and moods did
  not** — they became join tables when they gained structure (emphasis, facets, canonical vs.
  personal entries).
- `club_comments` spoiler gating is enforced by RLS: members see their own comments, or
  non-hidden comments at or before their own progress. The client also applies presentation
  gates; it is not the sole authorization boundary. See [Sharing](SHARING.md).

### Logic ported from the prototype

- **Reviewed library merges.** Book Details and Settings compare one owner-selected pair. The
  server checks both displayed book revisions and the relation snapshot before saving. A private
  `book_merge_receipts` row holds one reversible merge per surviving book. The transaction moves
  original read IDs, including same-day reads, verifies the inverse and preserves the shared corpus.
  Undo requires the original receipt and unchanged survivor and relations. Finish permanently
  discards the receipt. Individual copies, differing ISBNs, household-shared books and unsupported
  links (including structured series and published tropes) must remain separate. Import duplicate
  review folds incoming data through its own writer and does not create this receipt.
- **Merge engine** — `packages/core/src/merge.ts` decides the winning fields; the
  `merge_books(p_primary, p_loser, p_fields)` RPC applies them server-side, carrying reads
  (dedup by date), list memberships, contributors, tropes, moods and ownership onto the
  primary before deleting the loser.
- **CSV import** — `csv.ts` / `importMap.ts` map Goodreads/StoryGraph headers, merging by
  title+author and bringing ratings, shelves and real read dates.
- **Spoiler gate** — `spoiler.ts`, `comment.unit <= myProgress`.

## Saved discovery shortlists

`discovery_sessions` holds deliberate saved selections, separate from `books` and personal lists.
The composite primary key is `(owner_id, id)`, with `owner_id → profiles(id) ON DELETE CASCADE`.
The database permits at most 50 saved shortlists per reader and one to five picks per snapshot,
with a 64 KB document limit. A serialized quota check allows updating an existing snapshot at the
limit. Owner and identity cannot change through UPDATE. Explicit ACLs deny anonymous access;
authenticated SELECT/INSERT/UPDATE/DELETE are all restricted to the owner through RLS.

The version-1 document is `DiscoverySession` in `packages/core/src/discovery.ts`: its UUID,
creation time, chosen book/moods/genre, ordered public catalog identities, reasons, and dismissal
keys. It contains no personal book-row IDs, notes, ratings, or reading logs. Opening details,
saving a shortlist, or removing a saved shortlist changes no possession or reading history.
Snapshot book metadata can become stale; missing corpus records retain their saved identity and
cannot silently resolve to a different book. A missing record's detail preview disables Add.

Unsaved sessions and detail context use account-keyed TanStack Query entries and the existing
account-scoped offline cache. Saving requires connectivity and a current matching account;
there is no deferred offline write queue. Backup v9 adds counted `discovery_sessions` entries
containing only `id` and `document`. Restore validates snapshots before any writes, checks the
combined saved-session limit, and writes only under the receiving account. Older backups without
this section remain supported. Account deletion cascades the rows.

## Administrator catalog cover review

`corpus_cover_reviews` holds one current decision per shared work: the work fingerprint, revision,
state (`approved`, `flagged`, `deferred`), optional concern and note, browser image measurement,
reviewer, and timestamp. `corpus_cover_review_events` retains append-only decision history, including
previous/next cover and review values. Both tables reset platform grants explicitly; authenticated
read access is RLS-limited to corpus administrators and all reader writes are refused.

`admin_list_corpus_cover_reviews` reads a bounded, searchable page (maximum 25). A work whose
identity or cover fields no longer match its saved fingerprint returns as unreviewed. Missing images
and recorded identity/artwork concerns receive priority; unmeasured image quality stays unknown.

`admin_review_corpus_cover` locks the administrator and exact work, checks the supplied fingerprint
and review revision, and saves one explicit keep/replace/flag/defer/reopen decision. Approval requires
an attributed decoded-image measurement and a deliberate identity confirmation. Replacement invokes
`set_corpus_work_cover` inside the same transaction, retaining its source/Storage validation and
existing metadata audit. A review has no personal-copy writer and never modifies `books`, reading
history, possession, or the reader's chosen edition. No pre-existing work is backfilled by migration.

## Catalog metadata assessments

The administrator metadata workspace compares exact normalized title/full-author candidates and
checksum-valid ISBN-10/13 equivalents, with separate invalid-ISBN and missing-description queues.
It also flags invalid publication tuples through the existing calendar validator. Unknown dates
and valid partial precision are not errors. Invalid tuples extend legacy assessment fingerprints
with their exact axes, reopening only affected older reviews; valid/unknown assessments retain
their prior fingerprint. This read-time concern never repairs stored dates automatically.
`admin_list_corpus_metadata_reviews` returns at most 25 works (the UI requests 20) and ten related
records per work. `admin_review_corpus_metadata` checks the opened evidence fingerprint and review
revision. Only its description action changes bibliographic metadata, with explicit identity
confirmation, source link, and note; it also appends `work_metadata_edits`. It never routes through
the broad editor's manual-series intent. Assessments are not identity corrections or merge rulings.
Changed work or related-record evidence reopens old assessments. Notes and history stay admin-only;
personal copies and shared memberships are untouched. See `../tasks/catalog-metadata-review.md`.

`admin_correct_corpus_edition_details` is a separate, administrator-only action for either `pages`
or the complete `pub_y/pub_m/pub_d` tuple. The referenced ISBN must already belong to the work and
have no competing work assignment. Exact normalized title and complete recorded contributor names,
explicit confirmation, source URL, note, fingerprint and review revision are required. It cannot
repair identities, assign ISBNs, clear pages/the entire date, or change personal rows. Reduced date
precision clears the unsupported components and their provenance. The selected field's manual
provenance retains `referenceIsbn`, `sourceRef` and `observedAt`; it describes one reference edition,
not every ISBN attached to a work. Successful decisions append `work_metadata_edits` and the private
`edition_details` review event, increment the revision, and leave review state open. Notes remain
private. No existing row is repaired by migration.

The metadata snapshot advertises `editionCorrectionVersion: 1` and includes pages, complete date
precision and per-field provenance. Its separate `editionFingerprint` includes those fields plus
existing identity/peer evidence. The original assessment fingerprint is unchanged, so introducing
this capability does not reopen completed assessments. The edition action scopes and restores the existing transaction-local
series graph preservation guard around its update. Series triggers are unchanged; explicit series
writes (including same-value re-confirmation) retain reconciliation outside this narrow action.
See `../tasks/catalog-edition-corrections.md`.

`admin_confirm_corpus_series_membership` is a separate administrator-only reconciliation action for
an existing nonblank shared series tuple. The submitted name, position and count must exactly match
the locked work; the RPC cannot import a proposal or correct those values. It also refuses a pending
series suggestion. Explicit identity confirmation, an HTTPS source, explanation, review revision,
and the snapshot's separate `seriesFingerprint` are required. That fingerprint includes the work's
series evidence/provenance and active primary graph anchor without altering the established metadata
assessment or edition fingerprints.

The confirmation stores a manual relational observation and reviewer on the work, refreshes the
shared graph through its existing trigger, and deliberately sets the classifier transaction flag so
an unchanged trusted tuple reconciles eligible unknown/enrichment/corpus personal defaults. It does
not directly write personal rows; reader-selected and CSV-imported choices retain their existing
guards. A private `series_confirmation` metadata event retains the source and explanation, while the
overall metadata assessment state and note are preserved. There is no provider fetch, model call,
bulk writer, service-role grant, or migration backfill. See
`../tasks/catalog-series-confirmation.md`.

For reference-bound shared values, Add/Discover maps publication only when each present date
component names the selected valid ISBN (ISBN-10/13 equivalents match). Guided discovery with no
selected edition omits a reference-bound date. Shared adoption preserves an existing personal date
on mismatch. Delegated additions independently omit mismatched pages or the whole date while keeping
their existing selected ISBN and neutral possession flags. Internal `corpus_edition_fields_match`
is used only by the existing checked copy/adoption RPCs; their authorization and consent remain
unchanged. New corrections also retain the exact `referenceValue` payload. Consumers require it to
equal the current field/whole-date tuple, so an old citation cannot certify a subsequent scalar
edit. A scoped reference without a value snapshot is withheld. Unscoped historical values retain
legacy behavior, not new certification. See
`../tasks/edition-reference-consumers.md`.

## Reader guidance

`profiles.guidance` is a nullable, versioned presentation document. New accounts begin without a
choice; existing accounts retain the full interface. Mode, setup completion, coarse milestones,
explicitly introduced chapters and a resumable walkthrough stop travel in profile backup and are
removed with the account. `update_reader_guidance` merges owner-scoped observations under a row
lock. This field conveys no access rights and stores no reading-content identifiers or event log.
See `docs/tasks/reader-guidance.md`.

`profiles.show_reading_tips` independently controls selected introductions and workflow tips.
It defaults to true, uses the existing owner-only profile update policy, and travels with profile
backup. A backup without this optional field preserves the current preference. Turning it off
never hides controls, essential information, or the explicitly opened library guide. See
`../tasks/optional-reading-tips.md`.

## Personal edition and copy inventory

`books.copy_inventory` is null until explicit reader setup, then an atomic version-1 document with
`editions[]` and `copies[]`. Edition fields: UUID `id`, `label`, `format` (paperback, hardcover,
physical, ebook, audiobook, unknown), `isbn`, `publisher`, partial ISO `published`, nullable `pages`,
and HTTPS `cover`. Copy fields: UUID `id`, `editionId`, `state` (owned, borrowed, wishlist, unset),
`label`, and private `location`. Multiple copies may refer to the same edition. No uniqueness on
ISBN is implied, and a special edition may lack an ISBN. Limits are 100 editions and 500 copies.

`copy_inventory_revision` is server-managed. `save_copy_inventory` checks the active book owner,
locks its row, and refuses a stale differing document. Its identical retry returns the saved row.
Validation/projection applies to direct owner writes and restore too. Broad possession fields
become a compatibility projection for configured books; both paperback and hardback project as
physical `yes`. Per-edition detail remains intact. Parent ISBN, cover, reading history and plans
are not rewritten by inventory saves. An empty inventory clears possession but keeps the book.

Existing owner RLS, account deletion, personal Realtime and offline caching apply to this book
column. Household summaries get aggregate flags; private copy labels/locations are not added to
household RPCs. Backup v10 restores inventory after annotations to preserve sharing consent.
Legacy merges are blocked for configured inventories; no historical duplicate rows are collapsed.
See `../tasks/library-editions-copies.md`.

### Private edition release references

An edition in `books.copy_inventory` may retain an optional `sourceUrl` for an allowlisted Hardcover
or Penguin Random House book page. It is reader-visible provenance, not shared catalog verification.
The inventory remains version 1 with an optional field; backup v11 records the compatibility boundary.
Explicit release Add inserts the one edition/copy with the new parent book atomically. No migration
creates historical copy records. See `../tasks/discover-release-edition-handoff.md`.

## Product preferences

`profiles.product_preferences` is nullable JSON, paired with server-managed nonnegative
`product_preferences_revision`. Version 1 contains `enabledProducts` (a unique, nonempty set of
`reader` and/or `collector`), an `activeProduct` within that set, `initialChoiceComplete`, and
independent versioned documents in `presentation`. This is personal presentation data, never a
paid-access grant, workspace role, or ownership claim. Reader `arrangement` and `guidance` remain
separate compatibility documents; Collector presentation is not normalized through their parsers.

Migration `20261103010000` locks profiles while giving existing accounts a completed Reader choice
at revision 1. Later accounts begin null/revision 0. It preserves appearance, arrangement, guidance,
books, copies and reading history. Selection and product-specific entry remain inactive in this slice.

`save_product_preferences(owner_id, expected_revision, document)` requires the authenticated owner,
locks that profile, and compares revisions. An identical retry is read-only; a stale differing draft
returns HTTP 409. Ordinary profile updates cannot change either column. A newer root document is
preserved rather than downgraded. Opaque versioned presentation is retained for compatible product
implementations to interpret. The stored document is bounded to 8 KiB in Postgres JSON text.

Backup v12 exports the raw product document without the revision. Missing/null preferences in older
backups preserve the receiving account's choice. Compatible restore uses the owner RPC with a freshly
read revision before library writes; it never restores identity, paid grants or workspace authority.
Unsupported root documents and unknown profile fields stop restore before any writes. Readback and
export still preserve those newer product documents. Restore remains a multi-step operation, so a later
library failure may follow a successfully restored preference. Offline caching retains the raw document
inside the existing account-isolated profile cache. See `docs/tasks/account-types.md`.

## Account backup extensions

The shared backup host supports registered, opaque extension payloads keyed by a stable provider ID
within the existing `extensions` field. It contains no product-specific table or entitlement logic.
A build without the provider refuses that archive in preview and before restore requests, rather
than silently losing the extension. Archives with no extensions keep their existing behavior.
Provider counts are nonnegative safe integers and cannot replace public counts or another provider's
section. Malformed extension containers and incomplete manifests fail locally.

Providers may validate their references locally during export, preview and restore. Export receives
identity sets from the exact book/series rows being serialized. Book-scoped edition IDs and copy-to-
edition mappings distinguish null legacy inventory from explicitly configured empty inventory;
a copy UUID alone is not a cross-book identity. Orphaned evidence must block export or restore,
never quietly disappear. References contain no workspace access, billing grants or revision tokens.
Server-dependent eligibility remains the provider's restore preflight, before any account write.

Default providers restore after structured series, preserving the existing extension order. A
copy-dependent provider selects `restorePhase: 'after-copies'`: it runs only after every inventory
and historical annotation succeeds. All providers receive the original-to-restored book ID map plus
series and entry maps. Edition/copy UUIDs remain unchanged within the regenerated book; personal
book UUIDs do not. A failed inventory write prevents the later phase. Restore remains a staged,
non-atomic account operation: a later extension failure can leave earlier restored rows, and must
be reported without promising rollback. This contract does not itself add any condition records,
source handoff, product signup or production migration.

## Shared published editions and reader guidance defaults

`corpus_editions` belongs to `works`, independently of private copy inventory. Each UUID has an
optional canonical, globally unique valid ISBN, validated JSON bibliographic details, review flag,
revision, provenance and source URL. Published versions without ISBNs are permitted. Details include
edition title/statement, format, publisher, language, pages and the exact partial publication tuple.
`corpus_isbn_exclusions` prevents rejected work/ISBN assignments from being reacquired automatically.
`corpus_record_edits` retains administrator before/after snapshots and evidence, with no reader-copy
writer. All four new tables (including reports) revoke direct privileges from every API role.

`corpus_editions.credits` is an ordered, bounded JSON array of `StoredEditionCredit`: review ID,
source position, literal name/role label, normalized role, whole/named-part scope, edition basis,
source URL/locator/inspection time and the reviewed identity. It is additive shared bibliography;
the personal contributor enum, `book_authors`, reading history and backup payloads are unchanged.
The default empty array means no accepted credits, not a complete roster.
`corpus_edition_credit_reviews` retains the entire frozen bibliography-only evidence document,
including unsupported and unselected credits, reviewer attribution, target fingerprint and selected
indices. It revokes direct API access and exposes administrator-only prepare/read/apply functions.
Prepare writes only the review. Apply rechecks authority, current fingerprint, exact ISBN assignment,
creator identity, edition conflicts, inspection age and credit eligibility under locks. A same-ID,
same-selection retry returns the existing receipt without another write. A changed selection or
draft conflicts. Accepted credits append with a new edition revision; existing values are preserved. Later work or
edition identity changes mark retained entries `reviewRequired: true`; returning the old identity
does not revive them. A fresh confirmed review may append a current credit while retaining held
history. Page-count-only edits do not withdraw contributor qualification.
New manual reviews require first-party source inspection and a separate `EditionCreditSourceUseReview`.
The administrator records inspected applicable public terms or specific written permission, an HTTPS
reference without credentials or query parameters, a short explanation, inspection time and explicit
confirmation. Its only scope is retaining edition identity and literal credit facts; prose, images,
export and model input receive no permission from it. This is a human attestation, not an automated
legal determination or provider qualification. Missing, future or more-than-720-hour-old records block
new preparation/application. The unresolved form remains browser-only.
`corpus_edition_credit_source_use_receipts` freezes that record one-to-one with the review, with RLS
and no direct API privileges. Administrator history returns it; published credits do not expose its
reference or explanation. `admin_prepare_reviewed_edition_credits` freezes bibliography and receipt
atomically; the old prepare function is internal. Identical retries are read-only; changing either
document conflicts. Legacy pending reviews require a new review rather than a retrofitted receipt.
Already accepted credits and identical applied retries remain intact, including legacy records.
Neither a URL nor a provider/model claim supplies inspection or applicable permission. See
[`intake-reviewed-save-2026-10-18.md`](../tasks/intake-reviewed-save-2026-10-18.md).
Source adapters remain review-only. Their optional provider-scoped `sourceContributorId` and
role codes are transient review evidence; this change does not extend the stored-credit SQL shape.
Conflicting names/IDs and normalized-credit collisions produce withheld ordered credits, never
identity or field support. Source qualification records describe separate lookup/review/cache/storage/
export/model-input findings; they confer no catalog authority.

`get_corpus_record` returns a work's editions, guidance and series tuple/confirmed-graph flag,
the caller's unresolved reports (all for
an administrator), and administrator-only recent audit events. `admin_save_corpus_record` performs
reviewed edition/guidance/ISBN/report actions with role checks and a locked fingerprint.
`admin_push_corpus_record` saves one edition, guidance and/or saved series relationship atomically
from the same opened fingerprint. A series proposal includes the caller-owned personal book ID and
its exact saved name/position/count/status, and must match its active primary structured membership.
It reuses manual administrator series evidence and shared-graph reconciliation, including an unchanged
legacy tuple without a confirmed graph. Matching existing graph identity stays stable; personal
reader/import choices remain protected. The series audit retains the before/after tuple. Direct
admin mode permits absent evidence; optional evidence mode requires a link and
explanation. `corpus_record_edits.review_mode` and saved provenance distinguish these paths, and an
absent `source_url` remains null. Guidance changes carry a bounded field selection; unchecked
primary/secondary values remain unchanged. Provenance records the latest selected `fields` and
cumulative `reviewedFields`, so later partial updates preserve earlier review protection while
unreviewed genres retain the existing provider/removal completion behavior. Legacy reviews without
this list retain full protection. Both endpoints reuse the inaccessible
`corpus_admin_private.apply_corpus_record_change` helper. Input checks, work/ISBN ownership and
conflict protection apply in both modes; direct pushes cannot remove ISBNs or resolve reports.
`corpus_isbn_reports` belongs to its reporting profile and cascades on account deletion. Reports are
submitted by the personal book owner or administrator through `report_corpus_isbn`; they do not
write an identifier. They contribute to the existing metadata review queue and its fingerprint.

`select_corpus_edition` validates personal ownership, exact work, reviewed edition revision and the
expected personal ISBN/page/date tuple. It replaces only that tuple after reader review, refusing
configured inventories. `books.copy_inventory` continues to own private copy facts.

`works.shared_spice` and `shared_darkness` are nullable integers 0–5. Library reads join these into
optional `Book.sharedGuidance`; the personal level columns remain unchanged. `bookGuidance` uses
shared values only when the matching personal value is null. Zero overrides remain authoritative.
Displays, library filtering and recommendations use this view; persistence, backups and merges use
only the personal values. Reviewed shared genres resist automatic provider completion.
See `../tasks/corpus-editions-and-guidance.md`.

## Intake edition lookup

The scanner and importer share identity-checked enrichment. Exact Hardcover editions now join
Open Library as a source of selected-ISBN edition facts. Successful ISBN absence may recover only
work facts through a separate exact title/full-author lookup. Add and saved-book Edit may compare
bounded edition candidates; no candidate is automatically selected, registered as shared bibliography
or added to private inventory. Existing personal corrections and explicit save/review remain required.
See `../tasks/scanner-metadata-completeness.md`.

### Reader editions and read dates

A reader can mark a personal book or an individual edition as a special edition. A donated or given-away copy remains in the private inventory with its disposition. Neither state counts as a copy in hand. Each read can have its own start date and separate overall, physical and audio ratings. Older completions retain their original finish date, format and rating. Backup v13 includes these fields.

A household member can explicitly designate a saved image from their own admitted copy as the household display cover. The stored choice belongs to the household work and members can clear it. Catalog artwork and other readers' personal covers are separate. Administrators can publish a saved personal tag after reviewing the book and tag. The server checks the assignment and catalog identity again before recording the shared tag.

Private planner entries contain a title, optional author and series, and a date at the reader's chosen precision. Each row is either a release watch or a reading plan. Neither creates a library book, copy or completion. Personal backups carry these entries under the reader-planner extension and restore them by account and entry ID.

Personal series have stable IDs. The optional display name lets two series show the same title. Their unique filing names distinguish them in imports, book editors and older clients. Keeping both after a rename requires the reader to enter a distinction. An administrator's catalog review uses the series display title and rechecks its saved membership.
