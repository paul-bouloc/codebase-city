import { describe, expect, it } from 'vitest'
import { keptLive, type Live, type Photo, PhotoError, readPhoto } from './photo'
import { failureMessage, figureCaption, figureVeiled, tabTitle } from './progress-messages'
import { downloaded, inLine, megabytes, minutesUntil, sizeLimit, waited } from './progress-text'
import { progressView } from './progress-view'

const MB = 1024 * 1024

function photo(fields: Partial<Photo> = {}): Photo {
  return {
    repo: 'microsoft/vscode',
    state: 'building',
    stage: 'downloading',
    failure: null,
    limit: null,
    cancelledBy: null,
    position: null,
    queuedAt: new Date('2026-11-28T10:00:00Z'),
    startedAt: new Date('2026-11-28T10:01:00Z'),
    finishedAt: null,
    refunded: true,
    cost: 0,
    live: null,
    ...fields,
  }
}

function live(fields: Partial<Live> = {}): Live {
  return {
    step: 'downloading',
    downloadedBytes: 22 * MB,
    totalBytes: 38 * MB,
    keptFiles: 0,
    skippedFiles: 0,
    parsedFiles: 0,
    filesToParse: null,
    resolvedImports: 0,
    importsToResolve: null,
    islands: null,
    githubResumesAt: null,
    ...fields,
  }
}

describe('readPhoto', () => {
  const event = {
    repo: 'microsoft/vscode',
    sha: 'abc',
    state: 'building',
    stage: 'analyzing',
    failure: null,
    limit: null,
    cancelledBy: null,
    position: null,
    queuedAt: '2026-11-28T10:00:00Z',
    startedAt: '2026-11-28T10:01:00Z',
    finishedAt: null,
    cost: 1,
    refunded: false,
    live: {
      step: 'parsing',
      downloadedBytes: 100,
      totalBytes: null,
      keptFiles: 3,
      skippedFiles: 1,
      parsedFiles: 2,
      filesToParse: 3,
      resolvedImports: 0,
      importsToResolve: null,
      islands: null,
      githubResumesAt: null,
    },
  }

  it('reads an event with its figures', () => {
    const read = readPhoto(event)
    expect(read.state).toBe('building')
    expect(read.refunded).toBe(false)
    expect(read.live?.parsedFiles).toBe(2)
    expect(read.startedAt).toEqual(new Date('2026-11-28T10:01:00Z'))
  })

  it('reads who cancelled, and nothing it does not know', () => {
    const cancelled = { ...event, state: 'cancelled', stage: null, live: null }
    expect(readPhoto({ ...cancelled, cancelledBy: 'admin' }).cancelledBy).toBe('admin')
    expect(readPhoto({ ...cancelled, cancelledBy: 'launcher' }).cancelledBy).toBe('launcher')
    expect(readPhoto({ ...cancelled, cancelledBy: 'robot' }).cancelledBy).toBeNull()
    expect(readPhoto({ ...cancelled, cancelledBy: undefined }).cancelledBy).toBeNull()
  })

  it('reads a visitor’s event, without cost or figures', () => {
    const { cost: _, refunded: __, ...visitor } = event
    const read = readPhoto({ ...visitor, live: null })
    expect(read.refunded).toBeNull()
    expect(read.live).toBeNull()
  })

  it('refuses what it does not know', () => {
    expect(() => readPhoto({ ...event, state: 'lost' })).toThrow(PhotoError)
    expect(() => readPhoto({ ...event, queuedAt: 'never' })).toThrow(PhotoError)
    expect(() => readPhoto(null)).toThrow(PhotoError)
  })

  it('keeps the last figures once the analysis is over', () => {
    const figures = live()
    expect(keptLive(figures, photo({ state: 'done' }))).toBe(figures)
    const fresh = live({ step: 'parsing' })
    expect(keptLive(figures, photo({ live: fresh }))).toBe(fresh)
  })
})

describe('progressView', () => {
  it('shows the place in line while queued', () => {
    const view = progressView(photo({ state: 'queued', stage: null, position: 3 }), null)
    expect(view.step).toBe('queued')
    expect(view.outcome).toBe('running')
    expect(view.meta.queued).toBe('3rd in line')
    expect(view.stage).toBe('sea')
  })

  it('counts the download and the files sorted as it arrives', () => {
    const view = progressView(
      photo(),
      live({ keptFiles: 15_212, skippedFiles: 3_904, totalBytes: null }),
    )
    expect(view.step).toBe('downloading')
    expect(view.meta.queued).toBe('waited 1 min')
    expect(view.meta.downloading).toBe('22 MB')
    expect(view.detail.downloading).toBe(
      '15,212 kept · 3,904 skipped (generated, vendored, binary)',
    )
    expect(view.meta.reading).toBeUndefined()
  })

  it('marks reading done once parsing starts, with a bar', () => {
    const figures = live({
      step: 'parsing',
      downloadedBytes: 38 * MB,
      keptFiles: 15_212,
      skippedFiles: 3_904,
      parsedFiles: 9_840,
      filesToParse: 15_212,
    })
    const view = progressView(photo({ stage: 'analyzing' }), figures)
    expect(view.step).toBe('parsing')
    expect(view.meta.downloading).toBe('38 MB')
    expect(view.meta.reading).toBe('15,212 files')
    expect(view.detail.reading).toContain('15,212 kept')
    expect(view.meta.parsing).toBe('9,840 / 15,212 files')
    expect(view.bar).toEqual({ value: 9_840, max: 15_212, label: 'Files parsed' })
    expect(view.stage).toBe('islands')
  })

  it('marks skipped steps done and shows their results', () => {
    const figures = live({
      step: 'storing',
      downloadedBytes: 38 * MB,
      keptFiles: 120,
      parsedFiles: 120,
      filesToParse: 120,
      resolvedImports: 400,
      importsToResolve: 400,
      islands: 6,
    })
    const view = progressView(photo({ stage: 'storing' }), figures)
    expect(view.step).toBe('building')
    expect(view.meta.parsing).toBe('120 files')
    expect(view.meta.resolving).toBe('400 imports')
    expect(view.meta.mapping).toBe('6 islands')
    expect(view.meta.building).toBe('Placing 120 buildings')
    expect(view.stage).toBe('full')
  })

  it('follows the coarse stage when another instance runs the analysis', () => {
    const view = progressView(photo({ stage: 'analyzing' }), null)
    expect(view.step).toBe('parsing')
    expect(view.meta).toEqual({ queued: 'waited 1 min' })
  })

  it('pauses on GitHub’s limit', () => {
    const resumesAt = new Date('2026-11-28T10:05:00Z')
    const view = progressView(photo(), live({ githubResumesAt: resumesAt }))
    expect(view.outcome).toBe('paused')
    expect(view.resumesAt).toEqual(resumesAt)
    expect(view.meta.downloading).toBe('paused at 22 / 38 MB')
  })

  it('stops a failure where it happened', () => {
    const tooLarge = progressView(
      photo({ state: 'failed', failure: 'archive_too_large', limit: 512 * MB }),
      live(),
    )
    expect(tooLarge.step).toBe('downloading')
    expect(tooLarge.outcome).toBe('failed')
    expect(tooLarge.meta.downloading).toBe('512 MB +')

    const tooMany = progressView(
      photo({ state: 'failed', failure: 'too_many_files', limit: 50_000 }),
      live({ keptFiles: 50_001 }),
    )
    expect(tooMany.step).toBe('reading')
    expect(tooMany.meta.reading).toBe('50,000 +')

    const timeout = progressView(
      photo({ state: 'failed', failure: 'analysis_timeout' }),
      live({ step: 'resolving', resolvedImports: 10 }),
    )
    expect(timeout.step).toBe('resolving')
    expect(timeout.meta.resolving).toBe('stopped')
    expect(timeout.stage).toBe('first')
  })

  it('shows a cancelled build on its first step', () => {
    const view = progressView(photo({ state: 'cancelled', startedAt: null }), null)
    expect(view.step).toBe('queued')
    expect(view.outcome).toBe('cancelled')
    expect(view.meta.queued).toBe('cancelled')
  })

  it('shows the whole city once done', () => {
    const view = progressView(
      photo({ state: 'done' }),
      live({ step: 'storing', islands: 6, filesToParse: 10 }),
    )
    expect(view.outcome).toBe('done')
    expect(view.stage).toBe('city')
    expect(view.meta.mapping).toBe('6 islands')
    expect(view.meta.building).toBeUndefined()
  })
})

describe('failureMessage', () => {
  it('cites the limit in force', () => {
    expect(
      failureMessage(photo({ state: 'failed', failure: 'too_many_files', limit: 50_000 })),
    ).toEqual({
      title: 'This repository has too many files for Codebase City (over 50,000 kept files).',
      body: 'Your analysis was refunded.',
      actions: [],
    })
    expect(
      failureMessage(photo({ state: 'failed', failure: 'archive_too_large', limit: 512 * MB }))
        .title,
    ).toBe('This repository is too large for Codebase City (over 512 MB).')
    expect(
      failureMessage(photo({ state: 'failed', failure: 'unpacked_too_large', limit: 2560 * MB }))
        .title,
    ).toBe('This repository is too large once unpacked (over 2.5 GB).')
    expect(failureMessage(photo({ state: 'failed', failure: 'archive_too_large' })).title).toBe(
      'This repository is too large for Codebase City.',
    )
  })

  it('offers what may work', () => {
    const github = failureMessage(photo({ state: 'failed', failure: 'github_unavailable' }))
    expect(github.actions).toEqual(['try-again', 'github-status'])
    const unknown = failureMessage(photo({ state: 'failed', failure: 'something_new' }))
    expect(unknown.title).toBe('Something went wrong on our side.')
    expect(unknown.actions).toEqual(['try-again', 'open-issue'])
  })

  it('tells the refund to the launcher only', () => {
    const visitor = failureMessage(
      photo({ state: 'failed', failure: 'analysis_timeout', refunded: null }),
    )
    expect(visitor.body).toBe('Nothing was used on your side.')
  })
})

describe('figureCaption', () => {
  const running = progressView(photo(), live())

  it('follows the steps', () => {
    expect(figureCaption(running, 'a/b', false, null)).toEqual({
      tone: 'running',
      text: 'Charting the sea',
    })
    expect(figureCaption(running, 'a/b', true, null).tone).toBe('waiting')
    expect(figureVeiled(running, true)).toBe(true)
    expect(figureVeiled(running, false)).toBe(false)
  })

  it('names the city once built', () => {
    const done = progressView(photo({ state: 'done' }), live())
    expect(
      figureCaption(done, 'microsoft/vscode', false, { buildings: 15_212, islands: 6 }),
    ).toEqual({ tone: 'done', text: 'microsoft/vscode · 15,212 buildings on 6 islands' })
  })

  it('says where a failure stopped', () => {
    const failed = progressView(
      photo({ state: 'failed', failure: 'internal' }),
      live({ step: 'mapping' }),
    )
    expect(figureCaption(failed, 'a/b', false, null).text).toBe(
      'Stopped while mapping the architecture',
    )
  })
})

describe('progress texts', () => {
  it('writes sizes and waits', () => {
    expect(megabytes(0.4 * MB)).toBe('0.4')
    expect(megabytes(1204 * MB)).toBe('1,204')
    expect(downloaded(22 * MB, 38 * MB)).toBe('22 / 38 MB')
    expect(sizeLimit(400 * MB)).toBe('400 MB')
    expect(inLine(1)).toBe('1st in line')
    expect(inLine(2)).toBe('2nd in line')
    expect(inLine(11)).toBe('11th in line')
    expect(inLine(23)).toBe('23rd in line')
    const at = new Date('2026-11-28T10:00:00Z')
    expect(waited(at, new Date('2026-11-28T10:00:40Z'))).toBe('waited 40 s')
    expect(waited(at, new Date('2026-11-28T11:05:00Z'))).toBe('waited 1 h 5 min')
    expect(minutesUntil(new Date('2026-11-28T10:03:10Z'), at)).toBe(4)
    expect(minutesUntil(at, at)).toBe(1)
  })
})

describe('tabTitle', () => {
  it('tells the step while the build runs', () => {
    expect(
      tabTitle(progressView(photo({ stage: 'analyzing' }), live({ step: 'parsing' })), 'a/b'),
    ).toBe('Parsing… · a/b')
    expect(tabTitle(progressView(photo({ state: 'done' }), null), 'a/b')).toBeNull()
  })
})
