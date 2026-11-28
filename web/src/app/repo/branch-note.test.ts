import { describe, expect, it } from 'vitest'
import { branchNoteState, readBranchNote } from './branch-note'

describe('readBranchNote', () => {
  it('reads back the state it wrote', () => {
    const note = { shown: 'main', pasted: '2.3.x' }
    expect(readBranchNote(branchNoteState(note))).toEqual(note)
  })

  it('keeps a note without the pasted branch', () => {
    const note = { shown: 'main', pasted: null }
    expect(readBranchNote(branchNoteState(note))).toEqual(note)
  })

  it('ignores any other state', () => {
    expect(readBranchNote(null)).toBeNull()
    expect(readBranchNote('main')).toBeNull()
    expect(readBranchNote({ idx: 3 })).toBeNull()
    expect(readBranchNote({ branchNote: { shown: 'main' } })).toBeNull()
    expect(readBranchNote({ branchNote: null })).toBeNull()
  })
})
