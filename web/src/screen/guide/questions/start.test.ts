import { describe, expect, it } from 'vitest'
import type { EntryReason } from '../../../data/generated/EntryReason'
import type { ResultIndex } from '../../result-index'
import { type EntryRow, startKey, startList, startRows } from './start'
import {
  CONDUCTORS_NOTE,
  conductorReason,
  entryReason,
  groupHeading,
  NOTHING_MEASURED,
  START_QUESTION,
  startSubtitle,
  startSummary,
} from './start-text'

// Folders: 0 `/`, 1 `src`, 2 `apps/web`, 3 `cmd/tool`, 4 `apps`, 5 `cmd`.
const folderPaths = ['/', 'src', 'apps/web', 'cmd/tool', 'apps', 'cmd']
const parent = [null, 0, 4, 5, 0, 0]

interface City {
  /** Files as (folder, name). */
  files: [number, string][]
  entries?: { file: number | null; dir: number | null; reasons: EntryReason[]; command?: string }[]
  conductors?: { file: number | null; dir: number | null; count: number }[]
  pnpm?: boolean
}

function index({ files, entries = [], conductors = [], pnpm = false }: City): ResultIndex {
  const filePaths = files.map(([dir, name]) => (dir === 0 ? name : `${folderPaths[dir]}/${name}`))
  return {
    filePaths,
    folderPaths,
    result: {
      files: { dir: files.map(([dir]) => dir), name: files.map(([, name]) => name) },
      dirs: { parent },
      workspaces: pnpm ? [{ kind: 'pnpm', manifest: 0 }] : [],
      roles: {
        entries: {
          file: entries.map((entry) => entry.file),
          dir: entries.map((entry) => entry.dir),
          reasons: entries.map((entry) => entry.reasons),
          command: entries.map((entry) => entry.command ?? null),
        },
        conductors: {
          file: conductors.map((row) => row.file),
          dir: conductors.map((row) => row.dir),
          count: conductors.map((row) => row.count),
        },
        foundations: { file: [], dir: [], count: [] },
      },
    },
  } as unknown as ResultIndex
}

const entry = (reason: EntryReason, command: string | null = null): EntryRow => ({
  kind: 'entry',
  path: 'src/main.ts',
  folder: false,
  target: [0, null],
  reason,
  command,
  manager: 'npm',
})

describe('startList', () => {
  it('lists the entry points of the manifests first, in the order of the analysis', () => {
    const list = startList(
      index({
        files: [
          [1, 'server.ts'],
          [1, 'main.ts'],
          [1, 'cli.ts'],
          [1, 'index.ts'],
        ],
        entries: [
          { file: 0, dir: null, reasons: ['noImporter', 'conventionalName'] },
          { file: 1, dir: null, reasons: ['packageMain'] },
          { file: 3, dir: null, reasons: ['conventionalName'] },
          { file: 2, dir: null, reasons: ['packageBin'], command: 'harbor' },
        ],
      }),
    )
    expect(list.entries.map((row) => [row.path, row.reason])).toEqual([
      ['src/main.ts', 'packageMain'],
      ['src/cli.ts', 'packageBin'],
      ['src/server.ts', 'noImporter'],
      ['src/index.ts', 'conventionalName'],
    ])
    expect(list.entries[1]?.command).toBe('harbor')
  })

  it('ranks the conductors by the files they depend on', () => {
    const list = startList(
      index({
        files: [
          [1, 'a.ts'],
          [1, 'b.ts'],
        ],
        conductors: [
          { file: 0, dir: null, count: 12 },
          { file: 1, dir: null, count: 40 },
        ],
      }),
    )
    expect(list.conductors.map((row) => [row.path, row.dependencies])).toEqual([
      ['src/b.ts', 40],
      ['src/a.ts', 12],
    ])
  })

  it('names a Go package found by the graph by its folder, and puts it forward whole', () => {
    const list = startList(
      index({
        files: [[3, 'tool.go']],
        entries: [{ file: null, dir: 3, reasons: ['noImporter'] }],
        conductors: [{ file: null, dir: 3, count: 8 }],
      }),
    )
    expect(list.entries[0]).toMatchObject({ path: 'cmd/tool', folder: true, target: [null, 3] })
    expect(list.conductors[0]).toMatchObject({ path: 'cmd/tool', folder: true })
  })

  it('reads the tool that runs a script from the nearest lockfile', () => {
    const files: [number, string][] = [
      [0, 'pnpm-lock.yaml'],
      [0, 'package-lock.json'],
      [2, 'yarn.lock'],
      [2, 'server.ts'],
      [1, 'main.ts'],
      [3, 'run.ts'],
    ]
    const entries = [3, 4, 5].map((file) => ({
      file,
      dir: null,
      reasons: ['packageScript'] as EntryReason[],
      command: 'dev',
    }))
    const managers = startList(index({ files, entries })).entries.map((row) => row.manager)
    // The folder's own, else the nearest above; pnpm before npm in the same folder
    expect(managers).toEqual(['yarn', 'pnpm', 'pnpm'])
  })

  it('takes pnpm for a pnpm workspace without a lockfile, npm otherwise', () => {
    const city = (pnpm: boolean) =>
      index({
        files: [[1, 'main.ts']],
        entries: [{ file: 0, dir: null, reasons: ['packageScript'], command: 'dev' }],
        pnpm,
      })
    expect(startList(city(true)).entries[0]?.manager).toBe('pnpm')
    expect(startList(city(false)).entries[0]?.manager).toBe('npm')
  })

  it('goes through the entry points, then the conductors', () => {
    const list = startList(
      index({
        files: [
          [1, 'main.ts'],
          [1, 'app.ts'],
        ],
        entries: [{ file: 0, dir: null, reasons: ['packageMain'] }],
        conductors: [{ file: 1, dir: null, count: 3 }],
      }),
    )
    expect(startRows(list).map((row) => row.path)).toEqual(['src/main.ts', 'src/app.ts'])
  })
})

describe('entryReason', () => {
  it('says each reason in a few words', () => {
    const said: Record<EntryReason, string> = {
      packageMain: 'main in package.json',
      packageBin: 'bin in package.json',
      packageScript: 'script in package.json',
      pyprojectScript: 'script in pyproject.toml',
      setupCfgScript: 'console script in setup.cfg',
      goMain: 'Go main',
      mainModule: '__main__.py of its package',
      mainBlock: 'if __name__ == "__main__"',
      framework: 'Django or ASGI/WSGI file',
      conventionalName: 'named like an entry point',
      noImporter: 'no file imports it',
    }
    for (const [reason, text] of Object.entries(said)) {
      expect(entryReason(entry(reason as EntryReason))).toEqual({ reason: text, command: null })
    }
  })

  it('names a script, and runs it with the tool of its workspace', () => {
    const script = entry('packageScript', 'dev')
    expect(entryReason(script)).toEqual({ reason: 'script “dev”', command: 'npm run dev' })
    expect(entryReason({ ...script, manager: 'pnpm' }).command).toBe('pnpm dev')
    expect(entryReason({ ...script, manager: 'yarn' }).command).toBe('yarn dev')
    expect(entryReason({ ...script, manager: 'bun' }).command).toBe('bun run dev')
  })

  it('shows the command a bin, a Python script or a Go program gives as it is', () => {
    expect(entryReason(entry('packageBin', 'code'))).toEqual({
      reason: 'bin in package.json',
      command: 'code',
    })
    expect(entryReason(entry('pyprojectScript', 'fastapi')).command).toBe('fastapi')
    expect(entryReason(entry('goMain', 'memos')).command).toBe('memos')
  })
})

describe('the answer’s words', () => {
  const list = (entries: number, conductors: number) =>
    ({
      entries: Array.from({ length: entries }, () => entry('packageMain')),
      conductors: Array.from({ length: conductors }, () => ({})),
    }) as unknown as Parameters<typeof startSummary>[0]

  it('counts both groups', () => {
    expect(startSummary(list(5, 3))).toEqual({
      entries: '5 entry points',
      conductors: '3 conductors',
      rest: '· all shown in the city',
    })
    expect(startSummary(list(1, 1))).toMatchObject({
      entries: '1 entry point',
      conductors: '1 conductor',
    })
  })

  it('says a group is empty, and the other stays', () => {
    expect(startSummary(list(0, 3))).toEqual({
      entries: 'No entry point',
      conductors: '3 conductors',
      rest: null,
    })
    expect(startSummary(list(2, 0))).toMatchObject({ conductors: 'no conductor', rest: null })
  })

  it('says nothing was measured under the question when both are empty', () => {
    expect(startSubtitle(list(0, 0))).toBe(NOTHING_MEASURED)
    expect(startSubtitle(list(0, 1))).toBe(START_QUESTION.subtitle)
  })

  it('writes the headings and the conductors’ reason', () => {
    expect(groupHeading('ENTRY POINTS', 5)).toBe('ENTRY POINTS · 5')
    expect(conductorReason(4812)).toBe('depends on 4,812 files')
    expect(CONDUCTORS_NOTE).toMatch(/^Files that depend/)
  })
})

describe('startKey', () => {
  it('moves the active row with the arrows, Home and End, kept within the list', () => {
    expect(startKey('ArrowDown', null, 4)).toEqual({ kind: 'move', to: 0 })
    expect(startKey('ArrowDown', 1, 4)).toEqual({ kind: 'move', to: 2 })
    expect(startKey('ArrowDown', 3, 4)).toEqual({ kind: 'move', to: 3 })
    expect(startKey('ArrowUp', 0, 4)).toEqual({ kind: 'move', to: 0 })
    expect(startKey('Home', 2, 4)).toEqual({ kind: 'move', to: 0 })
    expect(startKey('End', 0, 4)).toEqual({ kind: 'move', to: 3 })
  })

  it('opens the active row with Enter, and takes Space for nothing', () => {
    expect(startKey('Enter', 2, 4)).toEqual({ kind: 'open', row: 2 })
    expect(startKey('Enter', null, 4)).toEqual({ kind: 'none' })
    expect(startKey(' ', 2, 4)).toEqual({ kind: 'none' })
  })

  it('leaves Esc to the screen, which goes back to the questions', () => {
    expect(startKey('Escape', 2, 4)).toBeNull()
    expect(startKey('ArrowLeft', 2, 4)).toBeNull()
  })

  it('does nothing on an empty list', () => {
    expect(startKey('ArrowDown', null, 0)).toEqual({ kind: 'none' })
    expect(startKey('Enter', null, 0)).toEqual({ kind: 'none' })
  })
})
