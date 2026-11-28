import { describe, expect, it } from 'vitest'
import { badgeMarkdown, latestHelp, shareHelp, shareLink, shortSha } from './share-link'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const VIEW = {
  origin: 'https://codebase.city',
  owner: 'microsoft',
  repo: 'vscode',
  sha: SHA,
  selection: { kind: 'file' as const, path: 'src/vs/editor/textModel.ts' },
  camera: { x: 3.2, y: 1.1, distance: 48, azimuth: 30, polar: 55 },
}

describe('shareLink', () => {
  it('stays on the commit, with the selection and the camera', () => {
    expect(shareLink(VIEW, false)).toBe(
      `https://codebase.city/microsoft/vscode/at/${SHA}#file=src/vs/editor/textModel.ts&cam=3.2,1.1,48,30,55`,
    )
  })

  it('loses its commit when it follows the latest analysis', () => {
    expect(shareLink(VIEW, true)).toBe(
      'https://codebase.city/microsoft/vscode#file=src/vs/editor/textModel.ts&cam=3.2,1.1,48,30,55',
    )
  })

  it('escapes the path, and keeps the camera alone without a selection', () => {
    const folder = { ...VIEW, selection: { kind: 'dir' as const, path: 'a b/c&d' } }
    expect(shareLink(folder, true)).toBe(
      'https://codebase.city/microsoft/vscode#dir=a%20b/c%26d&cam=3.2,1.1,48,30,55',
    )
    expect(shareLink({ ...VIEW, selection: null }, false)).toBe(
      `https://codebase.city/microsoft/vscode/at/${SHA}#cam=3.2,1.1,48,30,55`,
    )
    expect(shareLink({ ...VIEW, selection: null, camera: null }, true)).toBe(
      'https://codebase.city/microsoft/vscode',
    )
  })
})

describe('texts of the share panel', () => {
  it('names what the link keeps', () => {
    expect(shareHelp(VIEW.selection, 'vscode')).toBe(
      'Keeps the camera and the selected file (textModel.ts).',
    )
    expect(shareHelp({ kind: 'dir', path: 'src/vs/core' }, 'vscode')).toBe(
      'Keeps the camera and the selected folder (core).',
    )
    expect(shareHelp({ kind: 'dir', path: '' }, 'vscode')).toBe(
      'Keeps the camera and the selected folder (vscode).',
    )
    expect(shareHelp(null, 'vscode')).toBe('Keeps the camera.')
  })

  it('says what the switch does', () => {
    expect(shortSha(SHA)).toBe('a1b2c3d')
    expect(latestHelp(false, SHA)).toBe(
      'Off: the link stays on commit a1b2c3d, even after a rebuild.',
    )
    expect(latestHelp(true, SHA)).toBe('The link follows new analyses of the repository.')
  })

  it('points the badge at the repository, never a commit', () => {
    expect(badgeMarkdown(VIEW)).toBe(
      '[![View as a city](https://codebase.city/badge.svg)](https://codebase.city/microsoft/vscode)',
    )
  })
})
