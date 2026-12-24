import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBook } from '../../../../packages/core/src/book.fixture'

const { addRead, saveEntryHook, updateBook, chainPrompt } = vi.hoisted(() => ({
  addRead: vi.fn(),
  saveEntryHook: vi.fn(),
  updateBook: vi.fn(),
  chainPrompt: vi.fn(),
}))
vi.mock('../data/reads', () => ({ useSaveReadEntry: saveEntryHook }))
vi.mock('../data/books', () => ({
  useBooks: () => ({ data: [] }),
  useUpdateBook: () => ({ mutateAsync: updateBook }),
}))
vi.mock('../lib/chainPrompt', () => ({ maybeChainPrompt: chainPrompt }))
const { LogReadForm } = await import('./dialogs')

beforeEach(() => {
  vi.clearAllMocks()
  saveEntryHook.mockReturnValue({ mutateAsync: addRead })
  addRead.mockResolvedValue(undefined)
  updateBook.mockResolvedValue(undefined)
})

const readingBook = () =>
  makeBook({ id: 'b', title: 'Current reread', readStatus: 'Reading', progress: 45 })

describe('logging past and current reads', () => {
  it('binds the journal choice and retry identity to the original book and freezes an uncertain save', async () => {
    const close = vi.fn()
    addRead.mockRejectedValueOnce({ code: '', message: 'Connection lost' })
    render(<LogReadForm book={readingBook()} mode="journal" onClose={close} />)
    const picker = screen.getByRole('combobox', { name: 'Current reading status' })
    expect(picker).toHaveValue('')
    fireEvent.change(picker, { target: { value: 'Read' } })
    const request = saveEntryHook.mock.lastCall?.[2]
    expect(request).toMatchObject({
      id: expect.any(String),
      status: 'Read',
      expectedStatus: 'Reading',
      expectedProgress: 45,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save to read log' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed')
    expect(picker).toBeDisabled()
    expect(screen.getByLabelText('Date finished')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Save to read log' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(saveEntryHook.mock.lastCall?.[2]).toEqual(request)
    expect(updateBook).not.toHaveBeenCalled()
  })

  it('records a past completion without ending an active reread or requiring a rating', async () => {
    const close = vi.fn()
    render(<LogReadForm book={readingBook()} mode="past" onClose={close} />)
    fireEvent.change(screen.getByLabelText('Date finished'), { target: { value: '2025-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save to read log' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(addRead).toHaveBeenCalledExactlyOnceWith({
      date: '2025-01-01',
      format: 'Paperback',
      rating: 0,
      startedOn: '',
      physicalRating: 0,
      audioRating: 0,
      notes: '',
    })
    expect(updateBook).not.toHaveBeenCalled()
    expect(chainPrompt).not.toHaveBeenCalled()
  })

  it('edits an existing read with independent ratings and rejects reversed dates', async () => {
    const close = vi.fn()
    render(
      <LogReadForm
        book={readingBook()}
        mode="past"
        entry={{
          id: 'old-read',
          date: '2025-01-03',
          format: 'Audio',
          rating: 3,
          notes: 'Earlier',
          startedOn: '2025-01-01',
          physicalRating: 4,
          audioRating: 5,
        }}
        onClose={close}
      />,
    )
    fireEvent.change(screen.getByLabelText('Date started'), { target: { value: '2025-01-04' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save entry changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('finish date on or after')
    expect(addRead).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Date started'), { target: { value: '2025-01-02' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save entry changes' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(addRead).toHaveBeenCalledWith(
      expect.objectContaining({
        startedOn: '2025-01-02',
        physicalRating: 4,
        audioRating: 5,
        rating: 3,
      }),
    )
    expect(updateBook).not.toHaveBeenCalled()
  })

  it('keeps an unknown format unrecorded instead of inventing Paperback', async () => {
    const close = vi.fn()
    render(<LogReadForm book={makeBook({ ...readingBook(), format: '' })} onClose={close} />)
    expect(screen.getByLabelText('Format')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Save finished read' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(addRead).toHaveBeenCalledWith(expect.objectContaining({ format: '' }))
  })

  it('waits for the completion to save before finishing status and showing next-in-series', async () => {
    let completeRead!: () => void
    addRead.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          completeRead = resolve
        }),
    )
    const close = vi.fn()
    const book = readingBook()
    render(<LogReadForm book={book} onClose={close} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save finished read' }))
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(updateBook).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    completeRead()
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(updateBook).toHaveBeenCalledExactlyOnceWith({
      id: 'b',
      patch: { readStatus: 'Read', progress: 100 },
    })
    expect(chainPrompt).toHaveBeenCalledWith(book, [])
  })

  it.each(['past', 'finish'] as const)(
    'keeps a failed %s save open with the entered data and no status change',
    async (mode) => {
      addRead.mockRejectedValueOnce(new Error('Network unavailable'))
      const close = vi.fn()
      render(<LogReadForm book={readingBook()} mode={mode} onClose={close} />)
      fireEvent.change(screen.getByLabelText('Your thoughts on this read'), {
        target: { value: 'Keep my note' },
      })
      fireEvent.click(
        screen.getByRole('button', {
          name: mode === 'finish' ? 'Save finished read' : 'Save to read log',
        }),
      )
      expect(await screen.findByRole('alert')).toHaveTextContent('The read could not be saved')
      expect(screen.getByLabelText('Your thoughts on this read')).toHaveValue('Keep my note')
      expect(close).not.toHaveBeenCalled()
      expect(updateBook).not.toHaveBeenCalled()
      expect(chainPrompt).not.toHaveBeenCalled()
      fireEvent.click(
        screen.getByRole('button', {
          name: mode === 'finish' ? 'Save finished read' : 'Save to read log',
        }),
      )
      await waitFor(() => expect(close).toHaveBeenCalledOnce())
      expect(addRead).toHaveBeenCalledTimes(2)
    },
  )

  it('retries only status after the read was saved, without appending a duplicate completion', async () => {
    updateBook.mockRejectedValueOnce(new Error('Status update failed'))
    const close = vi.fn()
    render(<LogReadForm book={readingBook()} onClose={close} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save finished read' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your read is saved')
    expect(addRead).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    expect(chainPrompt).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Date finished')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry status update' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(addRead).toHaveBeenCalledOnce()
    expect(updateBook).toHaveBeenCalledTimes(2)
    expect(updateBook).toHaveBeenLastCalledWith({
      id: 'b',
      patch: { readStatus: 'Read', progress: 100 },
    })
    expect(chainPrompt).toHaveBeenCalledOnce()
  })
})
