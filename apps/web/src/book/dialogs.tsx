import { EditionLookup } from '../components/EditionLookup'
import { useRef, useState, type ReactNode } from 'react'
import {
  authorOf,
  bookGenres,
  bookSubgenres,
  normalizeBookGenres,
  normalizeIsbn,
  fromFirstLast,
  applyBookMergePicks,
  bookMergeOptions,
  type MergeFieldPicks,
  parseNumericFields,
  possessionPatch,
  possessionState,
  PUB_DAY,
  PUB_MONTH,
  PAGE_COUNT,
  PUB_YEAR,
  SERIES_COUNT,
  SERIES_POSITION,
  type Book,
  type Contributor,
  type SeriesStatus,
} from '@reverie/core'
import { Modal } from '../components/Modal'
import { CoverSheet } from '../components/CoverSheet'
import { Stars } from '../components/Stars'
import {
  FORMATS,
  OWNERSHIP_LABELS,
  READ_STATUS_OPTIONS,
  readStatusLabel,
} from '../library/constants'
import { useBooks, useUpdateBook } from '../data/books'
import { useSetContributors } from '../data/contributors'
import { useSyncBookSeries } from '../data/series'
import { useSaveReadEntry } from '../data/reads'
import {
  mergeReviewError,
  useMergePreview,
  usePerformMerge,
  useMergeReceipt,
  useResolveMerge,
} from '../data/mergeBooks'
import { maybeChainPrompt } from '../lib/chainPrompt'
import {
  BookEditor,
  BookEditorSection,
  BookMetadataFields,
  BookReadingStatus,
  BookRating,
  type BookEditorSectionId,
} from './BookMetadataFields'
import { OwnedCopies } from './OwnedCopies'
import { EditionCopies } from './EditionCopies'
import { MoodPicker } from '../components/MoodPicker'
import { useLabels } from '../skin/labels'
import { readableWriteError } from '../lib/writeErrors'
import { todayLocalDate } from '../lib/localDate'
import { publicationDateError } from '../lib/publicationDate'
import { Surface } from '../components/Surface'
import { LevelPicker } from '../components/LevelPicker'

/** Distinct contributor names across the library, for autocomplete. */
function useAuthorSuggestions(): string[] {
  const { data: books } = useBooks()
  const names = new Set<string>()
  for (const b of books ?? []) for (const c of b.contributors) if (c.name) names.add(c.name)
  return [...names].sort((a, b) => a.localeCompare(b))
}

const fieldClass =
  'h-10 w-full skin-field border border-line px-3 text-[14px] text-ink outline-none'
const fieldStyle = { background: 'var(--field)' } as const

function Field({ label, children, error }: { label: string; children: ReactNode; error?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] uppercase tracking-[0.15em] text-muted">{label}</span>
      {children}
      {/* Named right under the field that's wrong, so a rejected value is obvious and local. */}
      {error && (
        <span className="mt-1 block text-[11.5px]" style={{ color: 'var(--accent-ink)' }}>
          {error}
        </span>
      )}
    </label>
  )
}

export function LogReadForm({
  book,
  onClose,
  mode = 'finish',
  entry,
  onSaved,
}: {
  book: Book
  onClose: () => void
  entry?: import('../data/mappers').ReadRecord
  mode?: 'finish' | 'past' | 'journal'
  onSaved?: () => void
}) {
  const [initial] = useState(() => ({
    id: mode === 'journal' ? crypto.randomUUID() : '',
    expectedStatus: book.readStatus,
    expectedProgress: book.progress,
  }))
  const [status, setStatus] = useState<Book['readStatus'] | ''>('')
  const journal = mode === 'journal' && !entry
  const addRead = useSaveReadEntry(
    book.id,
    entry?.id,
    journal ? { ...initial, status: status || null } : undefined,
  )
  const { data: books } = useBooks()
  const updateBook = useUpdateBook(book.id)
  // Local, not UTC — see localDate.ts. West of UTC in the evening, toISOString() already reports
  // tomorrow, and this default is what a reread finished tonight silently landed on.
  const [date, setDate] = useState(() => entry?.date ?? todayLocalDate())
  const [format, setFormat] = useState(entry?.format ?? book.format)
  const [rating, setRating] = useState(entry?.rating ?? 0)
  const [startedOn, setStartedOn] = useState(entry?.startedOn ?? '')
  const [physicalRating, setPhysicalRating] = useState(entry?.physicalRating ?? 0)
  const [audioRating, setAudioRating] = useState(entry?.audioRating ?? 0)
  const [notes, setNotes] = useState(entry?.notes ?? '')
  const [savedRead, setSavedRead] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const submitting = useRef(false)
  async function save() {
    if (submitting.current) return
    if (date && startedOn > date) {
      setSaveError('Choose a finish date on or after the start date.')
      return
    }
    submitting.current = true
    setSaving(true)
    setSaveError('')
    let readSaved = savedRead
    try {
      // The completion and its rating belong to this read. A status retry must not append it twice.
      if (!readSaved) {
        await addRead.mutateAsync({
          date,
          format,
          rating,
          notes: notes.trim(),
          startedOn,
          physicalRating,
          audioRating,
        })
        readSaved = true
        setSavedRead(true)
      }
      if (mode === 'finish') {
        await updateBook.mutateAsync({ id: book.id, patch: { readStatus: 'Read', progress: 100 } })
      }
      onSaved?.()
      onClose()
      if (mode === 'finish') void maybeChainPrompt(book, books ?? [])
    } catch (error) {
      if (journal && (error as { code?: string } | null)?.code === 'PT409') {
        setSaveError('The book or log entry changed. Close and reopen the journal to review it.')
        return
      }
      if (journal && !(error as { code?: string } | null)?.code) {
        setUnconfirmed(true)
        setSaveError(
          'The save could not be confirmed. Retry to check this entry, or close and review your log.',
        )
        return
      }
      setSaveError(
        readSaved
          ? 'Your read is saved, but the current reading status could not be updated. Try again to finish that update.'
          : 'The read could not be saved. Your entries are still here; please try again.',
      )
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <Modal
      title={
        entry
          ? 'Edit read log entry'
          : journal
            ? 'Log a read'
            : mode === 'past'
              ? 'Log a past read'
              : 'Finish this read'
      }
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <p className="-mt-2 mb-4 text-[13px] text-muted">
        {entry
          ? `Update this reading of ${book.title}.`
          : journal
            ? `Record a completed read of ${book.title}. You can also change its current status in your library.`
            : mode === 'past'
              ? `Record an earlier read of ${book.title}. Your current reading status and progress stay as they are.`
              : `${book.title} — save this finish to your reading journal.`}
      </p>
      <div data-reading-tour-book={book.id} className="flex flex-col gap-3">
        <fieldset
          disabled={saving || savedRead || unconfirmed}
          className="flex min-w-0 flex-col gap-3"
        >
          {journal && (
            <Field label="Current reading status">
              <select
                className={fieldClass}
                style={fieldStyle}
                value={status}
                onChange={(e) => setStatus(e.target.value as Book['readStatus'] | '')}
              >
                <option value="">
                  Keep current status ({readStatusLabel(initial.expectedStatus)})
                </option>
                {READ_STATUS_OPTIONS.map((choice) => (
                  <option key={choice} value={choice}>
                    {readStatusLabel(choice)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {journal && status === 'Read' && (
            <p className="text-sm text-muted">Progress will be set to 100%.</p>
          )}
          {journal && status === 'Reading' && (
            <p className="text-sm text-muted">
              An active or paused read keeps its place. A new reread starts at 0%.
            </p>
          )}
          <Field label="Date started">
            <input
              type="date"
              className={fieldClass}
              style={fieldStyle}
              value={startedOn}
              onChange={(e) => setStartedOn(e.target.value)}
            />
          </Field>
          <Field label="Date finished">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={fieldClass}
              style={fieldStyle}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Format">
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value)}
                className={fieldClass}
                style={fieldStyle}
              >
                <option value="">Not recorded</option>
                {FORMATS.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </Field>
            <Field label="Overall rating">
              <div className="flex h-10 items-center">
                <Stars labelText="Overall rating" value={rating} step={0.5} onChange={setRating} />
              </div>
            </Field>
          </div>
          <div className="flex flex-wrap gap-4">
            <Field label="Physical rating">
              <Stars
                labelText="Physical rating"
                value={physicalRating}
                step={0.5}
                onChange={setPhysicalRating}
              />
            </Field>
            <Field label="Audio rating">
              <Stars
                labelText="Audio rating"
                value={audioRating}
                step={0.5}
                onChange={setAudioRating}
              />
            </Field>
          </div>
          <Field label="Your thoughts on this read">
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="How was this time through? Optional."
              className="skin-field w-full border border-line p-3 text-[14px] text-ink outline-none"
              style={fieldStyle}
            />
          </Field>
        </fieldset>
        {saveError && (
          <p role="alert" className="text-[14px] text-ink">
            {saveError}
          </p>
        )}
        <button
          type="button"
          disabled={saving}
          data-book-tour={mode === 'finish' ? 'reading-finish-save' : undefined}
          onClick={() => void save()}
          className="mt-1 h-11 skin-control skin-btn-primary text-[14px] font-semibold"
        >
          {saving
            ? 'Saving…'
            : savedRead
              ? 'Retry status update'
              : mode === 'finish'
                ? 'Save finished read'
                : entry
                  ? 'Save entry changes'
                  : 'Save to read log'}
        </button>
      </div>
    </Modal>
  )
}

export function EditDetails({
  book,
  onClose,
  initialSection,
}: {
  book: Book
  onClose: () => void
  initialSection?: BookEditorSectionId
}) {
  // Carries OwnedCopies too, whose format toggles each write the whole `owned` object.
  const updateBook = useUpdateBook(book.id)
  const labels = useLabels()
  const setContributors = useSetContributors()
  const syncBookSeries = useSyncBookSeries()
  const [quickSeries, setQuickSeries] = useState(initialSection === 'series')
  const suggestions = useAuthorSuggestions()
  const [contribs, setContribs] = useState<Contributor[]>(
    book.contributors.length ? book.contributors : fromFirstLast(book.first, book.last),
  )
  const [f, setF] = useState({
    title: book.title,
    isbn: book.isbn,
    series: book.series,
    position: book.position === '' ? '' : String(book.position),
    seriesCount: book.seriesCount == null ? '' : String(book.seriesCount),
    pages: book.pages == null ? '' : String(book.pages),
    status: book.status as string,
    genre: book.genre,
    format: book.format,
    pubY: book.pub.y == null ? '' : String(book.pub.y),
    pubM: book.pub.m == null ? '' : String(book.pub.m),
    pubD: book.pub.d == null ? '' : String(book.pub.d),
  })
  const opened = useRef({
    f,
    contribs,
    subs: bookSubgenres(book),
    genres: bookGenres(book),
    intensity: book.intensity,
    darkness: book.darkness,
  })
  const initialSeries = useRef({
    name: book.series.trim(),
    position: book.position === '' ? null : book.position,
    count: book.seriesCount ?? null,
  })
  // Subgenres are a multi-pick; the first selection leads (it colors the gradient). Picks made
  // under one genre survive a genre switch — nothing is silently dropped.
  const [subs, setSubs] = useState<string[]>(() => bookSubgenres(book))
  // Genres are a multi-pick too, same "first pick leads" convention as subs: the <select> above
  // stays the PRIMARY genre (it alone drives the gradient + subgenre vocabulary, unchanged);
  // extraGenres are additional tags a book can also carry (the romantasy shape import already
  // produces via normalizeImportGenres — this is what lets a hand-edited book match that, and
  // what lets the reader add a second tag to any book, not just imported ones).
  const [extraGenres, setExtraGenres] = useState<string[]>(() =>
    bookGenres(book).filter((g) => g !== book.genre),
  )
  const [intensity, setIntensity] = useState<number | null>(book.intensity)
  const [darkness, setDarkness] = useState<number | null>(book.darkness)
  const [isbnReviewed, setIsbnReviewed] = useState(false)
  const set = (k: keyof typeof f, v: string) => {
    if (k === 'isbn') setIsbnReviewed(false)
    setF((prev) => ({ ...prev, [k]: v }))
    setFieldErrors((prev) => (prev[k] ? { ...prev, [k]: undefined } : prev)) // typing clears its own error
  }
  const oldSeries = book.series.trim()
  const seriesNameChanged = f.series.trim() !== initialSeries.current.name
  const leavingSeries = !!oldSeries && seriesNameChanged && f.series.trim() !== oldSeries
  const [confirmingLeave, setConfirmingLeave] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<keyof typeof f, string | undefined>>
  >({})
  const [validationAttempt, setValidationAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [coverOpen, setCoverOpen] = useState(false)
  const [confirmExit, setConfirmExit] = useState(false)
  const draft = JSON.stringify([f, contribs, subs, extraGenres, intensity, darkness])
  const initialDraft = useRef(draft)
  const close = () => {
    if (saving) return
    if (draft !== initialDraft.current) setConfirmExit(true)
    else onClose()
  }

  /** All five numeric fields through the ONE parser, with the bounds the columns actually enforce. */
  const readNumbers = () =>
    parseNumericFields({
      position: { raw: f.position, spec: SERIES_POSITION },
      seriesCount: { raw: f.seriesCount, spec: SERIES_COUNT },
      pages: { raw: f.pages, spec: PAGE_COUNT },
      pubY: { raw: f.pubY, spec: PUB_YEAR },
      pubM: { raw: f.pubM, spec: PUB_MONTH },
      pubD: { raw: f.pubD, spec: PUB_DAY },
    })

  /**
   * Save, as ONE sequenced operation that either lands or reports where it stopped.
   *
   * Three independent writes used to be fired off side by side and the dialog closed immediately.
   * If the book patch was rejected — an out-of-range month was enough — the contributors RPC still
   * succeeded, leaving the byline changed and every other field reverted, with nothing said. So:
   * validate first (the rejection above is now impossible), then run the writes in order, stopping
   * at the first failure, and keep the dialog open so the reader can see and fix it.
   *
   * Order between the book write and the series sync is no longer forced by correctness — each
   * touches a disjoint column set now (`sync_book_series` reads the OLD series off the row itself,
   * not from anything `updateBook` wrote), so a failure between them leaves the series side
   * untouched and consistent: a reported non-save, not the half-committed state the old two-write
   * sequence could produce. Kept sequential anyway, by convention, adjacent to the write it's
   * conceptually paired with.
   */
  async function save() {
    if (saving) return
    setValidationAttempt((attempt) => attempt + 1)
    if (quickSeries) {
      const parsed = parseNumericFields({
        position: { raw: f.position, spec: SERIES_POSITION },
        seriesCount: { raw: f.seriesCount, spec: SERIES_COUNT },
      })
      if (!parsed.ok) {
        setFieldErrors(parsed.errors)
        setSaveError('Check the series number and length before saving.')
        setConfirmingLeave(false)
        return
      }
      setSaving(true)
      setSaveError(null)
      try {
        if (
          seriesNameChanged ||
          parsed.values.position !== initialSeries.current.position ||
          parsed.values.seriesCount !== initialSeries.current.count
        ) {
          await syncBookSeries.mutateAsync({
            book,
            newSeries: f.series,
            newPosition: parsed.values.position,
            newSeriesCount: parsed.values.seriesCount,
          })
        }
        if (f.status !== opened.current.f.status)
          await updateBook.mutateAsync({ id: book.id, patch: { status: f.status as SeriesStatus } })
        onClose()
      } catch (error) {
        setSaveError(readableWriteError(error))
        setSaving(false)
      }
      return
    }
    if (
      f.isbn.trim() !== opened.current.f.isbn.trim() &&
      f.isbn.trim() &&
      (!/^[0-9Xx -]{1,32}$/.test(f.isbn.trim()) || !normalizeIsbn(f.isbn))
    ) {
      setFieldErrors({ isbn: 'Enter a valid ISBN-10 or ISBN-13, or leave it blank.' })
      setSaveError('Check the ISBN before saving.')
      return
    }
    if (f.isbn.trim() !== opened.current.f.isbn.trim() && !isbnReviewed) {
      setSaveError('Review the ISBN change in Edition details before saving.')
      return
    }
    const parsed = readNumbers()
    // A blank title is REFUSED, not quietly reverted to the old one. Silently substituting a value
    // the reader didn't type is the same invisible write #78 exists to eliminate: the dialog would
    // close, the save would look successful, and the edit would simply not have happened.
    const errors: Partial<Record<keyof typeof f, string>> = parsed.ok ? {} : { ...parsed.errors }
    if (!f.title.trim()) errors.title = 'A book needs a title.'
    if (parsed.ok) {
      const publicationError = publicationDateError({
        y: parsed.values.pubY,
        m: parsed.values.pubM,
        d: parsed.values.pubD,
      })
      if (publicationError) {
        const field: 'pubY' | 'pubM' | 'pubD' =
          publicationError.field === 'year'
            ? 'pubY'
            : publicationError.field === 'month'
              ? 'pubM'
              : 'pubD'
        errors[field] = publicationError.message
      }
    }
    if (Object.keys(errors).length) {
      setFieldErrors(errors)
      setSaveError('Some values need fixing before this can save.')
      setConfirmingLeave(false)
      return
    }
    const {
      position: pos,
      seriesCount,
      pages,
      pubY,
      pubM,
      pubD,
    } = (parsed as Extract<typeof parsed, { ok: true }>).values

    setSaving(true)
    setSaveError(null)
    // `action` names the step, so a failure at any point says which one didn't save.
    try {
      const patch: Partial<Book> = {}
      const initial = opened.current
      if (f.title.trim() !== initial.f.title.trim()) patch.title = f.title.trim()
      if (f.isbn.trim() !== initial.f.isbn.trim()) patch.isbn = f.isbn.trim()
      if (intensity !== initial.intensity) patch.intensity = intensity
      if (darkness !== initial.darkness) patch.darkness = darkness
      if (f.pages !== initial.f.pages) patch.pages = pages
      if (f.status !== initial.f.status) patch.status = f.status as SeriesStatus
      if (f.genre !== initial.f.genre) patch.genre = f.genre
      const genres = normalizeBookGenres([f.genre, ...extraGenres])
      if (JSON.stringify(genres) !== JSON.stringify(initial.genres)) patch.genres = genres
      if (JSON.stringify(subs) !== JSON.stringify(initial.subs)) {
        patch.subgenres = subs
        patch.subgenre = subs[0] ?? ''
      }
      if (f.format !== initial.f.format) patch.format = f.format
      if (f.pubY !== initial.f.pubY || f.pubM !== initial.f.pubM || f.pubD !== initial.f.pubD)
        patch.pub = { y: pubY, m: pubM, d: pubD }
      if (Object.keys(patch).length) await updateBook.mutateAsync({ id: book.id, patch })
      // A title/date correction is not an explicit series choice. Calling the membership RPC
      // with untouched defaults would promote their claim to reader-authored and block later
      // trusted reconciliation. Compare with the opened draft, not a background refresh of the
      // book: a refreshed shared default is not a change the reader made in this editor.
      if (
        seriesNameChanged ||
        pos !== initialSeries.current.position ||
        seriesCount !== initialSeries.current.count
      ) {
        await syncBookSeries.mutateAsync({
          book,
          newSeries: f.series,
          newPosition: pos,
          newSeriesCount: seriesCount,
        })
      }
      // Contributors last: the most independent write, through its own RPC (it also refreshes the
      // primary first/last + byline).
      if (JSON.stringify(contribs) !== JSON.stringify(opened.current.contribs))
        await setContributors.mutateAsync({ bookId: book.id, contributors: contribs })
      onClose()
    } catch (err) {
      // The global MutationCache handler already surfaced the toast; this names the state INSIDE the
      // dialog and — crucially — leaves it OPEN, so nothing is silently half-applied behind a
      // dismissed sheet. Steps before the failure did land; the reader sees the form still showing
      // what they typed and can retry.
      setSaveError(readableWriteError(err))
      setSaving(false)
    }
  }

  return (
    <>
      <Modal
        title={quickSeries ? 'Edit series' : 'Edit details'}
        onClose={close}
        wide={!quickSeries}
        panelClassName="book-editor-dialog"
      >
        {quickSeries && <p className="mb-3 text-sm text-muted">{book.title}</p>}
        <BookEditor initialSection={initialSection} compact={quickSeries}>
          <fieldset disabled={saving} className="min-w-0">
            <BookMetadataFields
              value={f}
              onChange={set}
              contributors={contribs}
              onContributorsChange={setContribs}
              suggestions={suggestions}
              subgenres={subs}
              onSubgenresChange={setSubs}
              extraGenres={extraGenres}
              onExtraGenresChange={setExtraGenres}
              errors={fieldErrors}
              validationAttempt={validationAttempt}
              editionNotice={
                <>
                  <EditionLookup
                    title={f.title}
                    author={
                      contribs.find((c) => c.role === 'author' || c.role === 'co_author')?.name ||
                      ''
                    }
                    onSelect={(edition) => {
                      set('isbn', edition.isbn13)
                      // Saved corrections are preserved. The existing ISBN-change review remains required.
                      setF((previous) => ({
                        ...previous,
                        pages:
                          previous.pages || (edition.pageCount ? String(edition.pageCount) : ''),
                        ...(previous.pubY || previous.pubM || previous.pubD
                          ? {}
                          : {
                              pubY: edition.pubY ? String(edition.pubY) : '',
                              pubM: edition.pubM ? String(edition.pubM) : '',
                              pubD: edition.pubD ? String(edition.pubD) : '',
                            }),
                      }))
                    }}
                  />
                  {f.isbn.trim() !== opened.current.f.isbn.trim() ? (
                    <div className="mb-4 space-y-2 border border-line p-3 text-sm">
                      <p>
                        ISBN: {opened.current.f.isbn || 'Not recorded'} →{' '}
                        {f.isbn.trim() || 'Not recorded'}
                      </p>
                      <p>
                        This changes this book’s selected ISBN. Check its page count and publication
                        date against the new edition. Individual copies and shared catalog records
                        are unchanged.
                      </p>
                      <label className="flex min-h-11 items-start gap-3">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={isbnReviewed}
                          onChange={(e) => setIsbnReviewed(e.target.checked)}
                        />
                        I reviewed this edition’s ISBN, pages and publication date.
                      </label>
                    </div>
                  ) : undefined}
                </>
              }
              cover={
                <button
                  type="button"
                  onClick={() => setCoverOpen(true)}
                  className="book-editor-disclosure"
                >
                  Change cover…
                </button>
              }
            />
            <BookEditorSection id="reading" title="Your reading">
              <p className="text-sm text-muted">
                Reading status, ratings and moods save as you change them. Use Save details for the
                other fields.
              </p>
              <BookRating
                disabled={saving}
                value={book.rating}
                onChange={(rating) => updateBook.mutate({ id: book.id, patch: { rating } })}
              />
              <BookReadingStatus
                value={book.readStatus}
                onChange={(readStatus) =>
                  updateBook.mutate({
                    id: book.id,
                    patch: {
                      readStatus,
                      ...(readStatus === 'Reading' ? { readingNowHidden: false } : {}),
                    },
                  })
                }
              />

              <LevelPicker
                label={labels.intensity}
                glyph={labels.intensityGlyph}
                levels={labels.intensityLevels}
                value={intensity ?? book.sharedGuidance?.spice ?? 0}
                onChange={setIntensity}
                name="intensity"
              />
              <p className="mt-2 text-sm text-muted">
                {intensity == null
                  ? book.sharedGuidance?.spice != null
                    ? `Using shared guidance: ${book.sharedGuidance.spice}/5.`
                    : 'Not assessed. Choose a level to save your own assessment.'
                  : 'Your personal assessment overrides shared guidance.'}
              </p>
              {intensity != null && (
                <button
                  type="button"
                  className="min-h-11 text-sm underline"
                  onClick={() => setIntensity(null)}
                >
                  Use shared spice guidance
                </button>
              )}
              <LevelPicker
                label={labels.darkness}
                glyph={labels.darknessGlyph}
                levels={labels.darknessLevels}
                value={darkness ?? book.sharedGuidance?.darkness ?? 0}
                onChange={setDarkness}
                name="darkness"
              />
              <p className="mt-2 text-sm text-muted">
                {darkness == null
                  ? book.sharedGuidance?.darkness != null
                    ? `Using shared guidance: ${book.sharedGuidance.darkness}/5.`
                    : 'Not assessed. Choose a level to save your own assessment.'
                  : 'Your personal assessment overrides shared guidance.'}
              </p>
              {darkness != null && (
                <button
                  type="button"
                  className="min-h-11 text-sm underline"
                  onClick={() => setDarkness(null)}
                >
                  Use shared darkness guidance
                </button>
              )}
              {/* Mood — the reader's own impression (how it landed). Reader-assigned, never derived; assigns
          persist immediately (book_moods), independent of this form's Save. */}
              <div className="mt-3">
                <span className="mb-1 block text-[11px] uppercase tracking-[0.15em] text-muted">
                  Mood
                </span>
                <p className="mb-1.5 text-[12px] text-muted">
                  How did it land on you? Optional, and yours alone.
                </p>
                <MoodPicker book={book} />
              </div>
            </BookEditorSection>
            <BookEditorSection id="copies" title="Your copies">
              <p className="text-sm text-muted">
                Copy changes save separately. Your reading history stays with the book.
              </p>
              <div className="mt-4">
                <span className="mb-1 block text-[11px] uppercase tracking-[0.15em] text-muted">
                  Your copies
                </span>
                {book.copyInventory ? (
                  <EditionCopies book={book} />
                ) : (
                  <OwnedCopies
                    possession={possessionState(book)}
                    owned={book.owned}
                    onChange={(owned) => updateBook.mutate({ id: book.id, patch: { owned } })}
                    onPossessionChange={(next) =>
                      updateBook.mutate({ id: book.id, patch: possessionPatch(next) })
                    }
                  />
                )}
              </div>
            </BookEditorSection>
          </fieldset>
        </BookEditor>
        <div className="book-editor-actions">
          {quickSeries && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setQuickSeries(false)}
              className="book-editor-disclosure"
            >
              Full book details…
            </button>
          )}
          {/* Clearing or renaming the series REMOVES this book's slot from that series' reading order —
          the same removal the series page's ✕ performs. Destructive enough to name before it happens. */}
          {confirmingLeave ? (
            <Surface tone="field" radius="card" pad={2} className="mt-4">
              <p className="text-[13px] text-ink">
                {f.series.trim()
                  ? `Use ${f.series.trim()} as the main series? Its existing place in ${oldSeries} will remain as an additional series.`
                  : `This removes the book’s slot from ${oldSeries}.`}{' '}
                <span className="text-muted">
                  {f.series.trim()
                    ? 'The book stays in your library.'
                    : `The book stays in your library. Fetching ${oldSeries} again won’t bring this slot back.`}
                </span>
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmingLeave(false)}
                  className="h-11 flex-1 skin-control-quiet border border-line text-[13.5px] font-semibold text-ink"
                  style={{
                    background: 'var(--card)',
                  }}
                >
                  Keep it in {oldSeries}
                </button>
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={saving}
                  className="h-11 flex-1 skin-control text-[14px] font-semibold disabled:opacity-50"
                  style={{
                    background: 'linear-gradient(135deg, var(--primary), var(--gold))',
                    color: 'var(--on-primary)',
                  }}
                >
                  {saving ? 'Saving…' : f.series.trim() ? 'Save main series' : 'Save and remove'}
                </button>
              </div>
            </Surface>
          ) : (
            <button
              type="button"
              onClick={() => (leavingSeries ? setConfirmingLeave(true) : void save())}
              disabled={saving}
              className="mt-4 h-11 w-full skin-control text-[14px] font-semibold disabled:opacity-40"
              style={{
                background: 'linear-gradient(135deg, var(--primary), var(--gold))',
                color: 'var(--on-primary)',
              }}
            >
              {saving ? 'Saving…' : quickSeries ? 'Save series' : 'Save details'}
            </button>
          )}
          {/* The dialog stays OPEN on failure — the reader keeps what they typed and can see why. */}
          {saveError && (
            <p role="alert" className="mt-2 text-[12.5px]" style={{ color: 'var(--accent-ink)' }}>
              {saveError}
            </p>
          )}
        </div>
      </Modal>
      {coverOpen && <CoverSheet book={book} onClose={() => setCoverOpen(false)} />}
      {confirmExit && (
        <Modal title="Leave these changes?" onClose={() => setConfirmExit(false)}>
          <p className="text-[14px] text-ink">
            Your detail changes have not all been saved. Covers, reading status, ratings, moods and
            copy changes save separately and will be kept.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              className="skin-control skin-btn-primary min-h-11 px-4"
              onClick={() => setConfirmExit(false)}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="skin-control skin-btn-secondary min-h-11 px-4"
              onClick={onClose}
            >
              Leave changes
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

/** Union two books' inline refs (moods/tropes) by id, preserving order primary-first. */
function unionRefs<T extends { id: string; name: string }>(a: readonly T[], b: readonly T[]): T[] {
  const byId = new Map<string, T>()
  for (const x of [...a, ...b]) if (!byId.has(x.id)) byId.set(x.id, x)
  return [...byId.values()]
}

/** The list of formats a merged copy is marked as owning, for the diff. */
function ownedFormatList(owned: Book['owned']): string[] {
  const out: string[] = []
  if (owned.physical === 'hardcover') out.push('Hardcover')
  else if (owned.physical === 'paperback') out.push('Paperback')
  else if (owned.physical === true) out.push('Physical')
  if (owned.ebook) out.push('eBook')
  if (owned.audiobook) out.push('Audiobook')
  return out
}

function DiffRow({
  label,
  children,
  changed,
}: {
  label: string
  children: ReactNode
  changed?: boolean
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <span className="w-24 flex-none text-[11px] uppercase tracking-[0.12em] text-muted">
        {label}
      </span>
      <span className="flex-1 text-[13px] text-ink">{children}</span>
      {changed && (
        <span
          className="flex-none text-[10px] font-semibold uppercase tracking-wide"
          style={{ color: 'var(--accent-ink)' }}
        >
          updated
        </span>
      )}
    </div>
  )
}

/**
 * The pre-merge diff (docs/archive/task-manual-merge.md §2). Merging folds two records into one, so
 * the reader sees the exact outcome first: which record survives, the four-state ownership union, the
 * format flags, and every mood/trope + read that carries over. The union comes from the SAME core
 * merge engine the RPC applies — no second merge path.
 */
function MergePreview({
  primary,
  loser,
  pending,
  onBack,
  onConfirm,
  error,
  onClose,
}: {
  primary: Book
  loser: Book
  pending: boolean
  onBack: () => void
  error: unknown
  onConfirm: (picks: MergeFieldPicks, revision: string) => void
  onClose: () => void
}) {
  /*
   * Per-field picks over the engine's defaults — same model as DuplicateReview's picker: absent
   * key = the engine's answer, so an untouched dialog confirms exactly what it confirmed before
   * the picker existed. The preview below renders the PICK-AWARE merge, so flipping a field
   * updates the rows a reader is already looking at rather than a separate summary.
   */
  const [picks, setPicks] = useState<Record<string, boolean>>({})
  const [sameRecord, setSameRecord] = useState(false)
  const [reviewId] = useState(() => crypto.randomUUID())
  const preview = useMergePreview(primary.id, loser.id, reviewId)
  const options = bookMergeOptions(primary, loser)
  const merged = applyBookMergePicks(primary, loser, picks)
  const moods = unionRefs(primary.moods, loser.moods)
  const tropes = unionRefs(primary.tropes, loser.tropes)
  const formats = ownedFormatList(merged.owned)
  // Compare the WORD, not the column: a merge that turns "wishlist" into "owned" changes two flags
  // and the reader needs to see that as one possession change, in the vocabulary the control uses.
  const mergedPossession = possessionState(merged)
  const primaryPossession = possessionState(primary)
  const ownershipChanged = mergedPossession !== primaryPossession
  const titleDropped = loser.title.trim() !== primary.title.trim()

  return (
    <Modal title="Review the merge" wide onClose={onClose}>
      <p className="-mt-2 mb-3 text-[13px] text-muted">
        <span className="font-semibold text-ink">{loser.title}</span> folds into{' '}
        <span className="font-semibold text-ink">{primary.title}</span>, then it’s removed. You can
        undo this merge from the surviving book until its details or linked records change.
      </p>

      <Surface tone="field" radius="card" pad={2}>
        <DiffRow label="Survivor">
          <span className="font-semibold">{merged.title}</span>
          <span className="block text-[12px] text-muted">
            {authorOf(merged) || authorOf(primary) || 'Unknown author'}
          </span>
        </DiffRow>
        <DiffRow label="Ownership" changed={ownershipChanged}>
          {OWNERSHIP_LABELS[mergedPossession]}
          {ownershipChanged && (
            <span className="text-[12px] text-muted">
              {' '}
              — was {OWNERSHIP_LABELS[primaryPossession]}, took the stronger
            </span>
          )}
        </DiffRow>
        <DiffRow label="Formats">
          {formats.length ? formats.join(' · ') : <span className="text-muted">none marked</span>}
        </DiffRow>
        <DiffRow label="Series">
          {merged.series ? (
            `${merged.series}${merged.position !== '' ? ` #${merged.position}` : ''}`
          ) : (
            <span className="text-muted">none</span>
          )}
        </DiffRow>
        <DiffRow label="Cover">
          {merged.cover ? (
            merged.cover === primary.cover ? (
              'kept this one’s'
            ) : (
              'taken from the other'
            )
          ) : (
            <span className="text-muted">none</span>
          )}
        </DiffRow>
        <DiffRow label="Rating">
          {merged.rating ? `${merged.rating}★` : <span className="text-muted">unrated</span>}
        </DiffRow>
        <DiffRow label="Reading status">
          {preview.data
            ? preview.data.reads
              ? 'Read'
              : merged.readStatus === 'unset'
                ? 'Not set'
                : merged.readStatus
            : 'Checking…'}
        </DiffRow>
        <DiffRow label="Reads">
          {preview.data ? `${preview.data.reads} kept (from both)` : 'Checking linked reads…'}
        </DiffRow>
        <DiffRow label="Moods">
          {moods.length ? (
            moods.map((m) => m.name).join(', ')
          ) : (
            <span className="text-muted">none</span>
          )}
        </DiffRow>
        <DiffRow label="Tropes">
          {tropes.length ? (
            tropes.map((t) => t.name).join(', ')
          ) : (
            <span className="text-muted">none</span>
          )}
        </DiffRow>
      </Surface>

      {options.length > 0 && (
        <details open className="mt-2">
          <summary className="cursor-pointer list-none text-[12.5px] text-muted marker:content-none">
            <span className="underline">Choose fields ({options.length})</span> — the rows above
            update as you pick
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1" data-testid="merge-book-picker">
            {options.map((o) => (
              <li key={o.key}>
                <label className="flex items-start gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={picks[o.key] ?? o.take}
                    onChange={(e) => setPicks((prev) => ({ ...prev, [o.key]: e.target.checked }))}
                  />
                  <span className="min-w-0">
                    <span className="text-ink">{o.label}</span>{' '}
                    <span className="mt-1 grid grid-cols-2 gap-3">
                      <span className="min-w-0 break-words text-muted">
                        <span className="block font-semibold">Keep this book</span>
                        {o.mine || 'Not recorded'}
                      </span>
                      <span className="min-w-0 break-words text-muted">
                        <span className="block font-semibold">Take the other book</span>
                        {o.theirs || 'Not recorded'}
                      </span>
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="mt-3 text-[12px] text-muted">
        {titleDropped ? `“${loser.title}” (the other title) is dropped. ` : ''}
        List memberships from both move to the survivor.
      </p>

      <p className="mt-2 text-[13px] text-ink">
        Keep {primary.title} · {authorOf(primary) || 'Unknown author'} · {primary.isbn || 'No ISBN'}
        <br />
        Fold in {loser.title} · {authorOf(loser) || 'Unknown author'} · {loser.isbn || 'No ISBN'}
      </p>
      <label className="mt-2 flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={sameRecord}
          onChange={(e) => setSameRecord(e.target.checked)}
        />
        These records describe the same library entry. I want to keep one.
      </label>
      {error != null && <p role="alert">{mergeReviewError(error)}</p>}
      {preview.error && <p role="alert">{mergeReviewError(preview.error)}</p>}
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={onBack}
          disabled={pending}
          className="h-11 flex-1 skin-control border border-line text-[13.5px] font-semibold text-ink disabled:opacity-50"
          style={{ background: 'var(--card)' }}
        >
          Back
        </button>
        <button
          type="button"
          onClick={() => preview.data && onConfirm(picks, preview.data.revision)}
          disabled={
            !sameRecord || pending || !preview.data || preview.isFetching || !!preview.error
          }
          className="h-11 flex-1 skin-control text-[14px] font-semibold disabled:opacity-50"
          style={{
            background: 'linear-gradient(135deg, var(--primary), var(--gold))',
            color: 'var(--on-primary)',
          }}
        >
          {pending ? 'Merging…' : 'Merge these records'}
        </button>
      </div>
    </Modal>
  )
}

export function MergeDialog({
  book,
  allBooks,
  onClose,
}: {
  book: Book
  allBooks: Book[]
  onClose: () => void
}) {
  const merge = usePerformMerge()
  const [q, setQ] = useState('')
  const [reviewPair, setReviewPair] = useState<{ primary: Book; loser: Book } | null>(null)
  const candidates = allBooks
    .filter((b) => b.id !== book.id && !b.copyInventory)
    .filter((b) => `${b.title} ${authorOf(b)}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 25)

  if (book.copyInventory)
    return (
      <Modal title="Keep editions and copies together" onClose={onClose}>
        <p className="text-[14px] leading-relaxed text-ink">
          This book has individual editions and copies. Duplicate merging is unavailable so those
          records stay intact. Use Your editions &amp; copies to manage its collection.
        </p>
      </Modal>
    )

  if (reviewPair)
    return (
      <MergePreview
        primary={reviewPair.primary}
        loser={reviewPair.loser}
        pending={merge.isPending}
        onBack={() => {
          merge.reset()
          setReviewPair(null)
        }}
        onClose={onClose}
        error={merge.error}
        onConfirm={(picks, revision) =>
          merge.mutate({ ...reviewPair, picks, revision }, { onSuccess: onClose })
        }
      />
    )

  return (
    <Modal title="Merge into this book" onClose={onClose}>
      <p className="-mt-2 mb-3 text-[13px] text-muted">
        Pick the duplicate to fold into “{book.title}”. You’ll see exactly what survives before
        anything changes — its reads, moods, tropes, rating, cover, and list memberships merge in.
      </p>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search your library…"
        aria-label="Search for a book to merge"
        className={fieldClass}
        style={fieldStyle}
      />
      <ul className="mt-3 flex max-h-[50dvh] flex-col gap-1.5 overflow-y-auto">
        {candidates.map((b) => (
          <li key={b.id}>
            <button
              type="button"
              onClick={() => setReviewPair({ primary: book, loser: b })}
              className="flex w-full items-center justify-between gap-3 skin-control-quiet border border-line px-3 py-2 text-left"
              style={{
                background: 'var(--field)',
              }}
            >
              <span>
                <span className="text-[14px] font-semibold text-ink">{b.title}</span>
                <span className="block text-[12px] text-muted">
                  {authorOf(b) || 'Unknown author'}
                  {b.isbn && ` · ISBN ${b.isbn}`}
                  {b.rating != null && ` · ${b.rating}★`}
                </span>
              </span>
              <span className="text-[12px] font-semibold text-primary">Compare →</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}

/** The receipt lives on the server, so recovery survives navigation and reload. */
export function MergeRecovery({ bookId, children }: { bookId: string; children?: ReactNode }) {
  const receipt = useMergeReceipt(bookId)
  const resolve = useResolveMerge(bookId)
  if (receipt.isError)
    return (
      <button type="button" className="underline" onClick={() => void receipt.refetch()}>
        Couldn’t check merge history. Retry
      </button>
    )
  if (!receipt.data) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      <button
        type="button"
        disabled={resolve.isPending}
        className="skin-control skin-btn-secondary px-3 py-2"
        onClick={() => resolve.mutate({ receipt: receipt.data!, undo: true })}
      >
        Undo last merge
      </button>
      <button
        type="button"
        disabled={resolve.isPending}
        className="underline"
        onClick={() => {
          if (window.confirm('Finish this merge permanently and discard its undo?'))
            resolve.mutate({ receipt: receipt.data!, undo: false })
        }}
      >
        Finish merge permanently
      </button>
      {resolve.error && <p role="alert">{mergeReviewError(resolve.error)}</p>}
    </div>
  )
}
