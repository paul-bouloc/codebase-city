import { useEffect } from 'react'
import type { CityEngine } from '../../city/engine/city-engine'
import { escapeTarget } from './city-escape'

export interface EscapeState {
  portOpen: boolean
  // About or Share, hanging from the top bar.
  popoverOpen: boolean
  sheetShown: boolean
  hasSelection: boolean
  guideOpen: boolean
  answerOpen: boolean
}

/**
 * Esc that no panel took: closes the open panel first, then leaves an answer for the questions,
 * then clears the selection, then folds the guide.
 */
export function useEscapeKey(
  engine: CityEngine | null,
  { portOpen, popoverOpen, sheetShown, hasSelection, guideOpen, answerOpen }: EscapeState,
  closePopover: () => void,
  closeSheet: () => void,
  clearSelection: () => void,
  foldGuide: () => void,
  leaveAnswer: () => void,
): void {
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      const target = escapeTarget({
        panelOpen: portOpen || popoverOpen || sheetShown,
        hasSelection,
        guideOpen,
        answerOpen,
      })
      if (target === 'panel') {
        if (portOpen) {
          engine?.closePort()
        } else if (popoverOpen) {
          closePopover()
        } else {
          closeSheet()
        }
      } else if (target === 'answer') {
        leaveAnswer()
      } else if (target === 'selection') {
        clearSelection()
      } else if (target === 'guide') {
        foldGuide()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [
    engine,
    portOpen,
    popoverOpen,
    sheetShown,
    hasSelection,
    guideOpen,
    answerOpen,
    closePopover,
    closeSheet,
    clearSelection,
    foldGuide,
    leaveAnswer,
  ])
}
