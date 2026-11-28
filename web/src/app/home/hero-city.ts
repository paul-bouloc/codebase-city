import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { exactCount } from '../../ui/display/count-format'
import type { RepoName } from '../routes/repo-name'

/**
 * The city beside the hero: light (47 kB compressed, 14 islands) and among the examples. vscode,
 * in the design, weighs 812 kB and 20,803 buildings.
 */
export const HERO_REPO: RepoName = { owner: 'fastapi', repo: 'fastapi' }

function counted(count: number, one: string, many: string): string {
  return `${exactCount(count)} ${count === 1 ? one : many}`
}

/** "3,049 files · 14 islands", from the city itself. */
export function heroCaption(result: AnalysisResult): string {
  return `${counted(result.files.dir.length, 'file', 'files')} · ${counted(result.islands.dir.length, 'island', 'islands')}`
}

interface DataSaver {
  connection?: { saveData?: boolean }
}

/**
 * Whether to draw the hero's city: not when the visitor asked to save data (the engine and the
 * city weigh a quarter of a megabyte), nor without WebGL 2, which the engine needs.
 */
export function wantsHeroCity(browser: Navigator & DataSaver = navigator): boolean {
  return !browser.connection?.saveData && canDrawCity()
}

function canDrawCity(): boolean {
  try {
    const context = document.createElement('canvas').getContext('webgl2')
    context?.getExtension('WEBGL_lose_context')?.loseContext()
    return context !== null
  } catch {
    return false
  }
}

/** Calls back once the page has loaded and the browser is idle; returns a cancel. */
export function whenIdle(then: () => void): () => void {
  let cancelled = false
  let idle: number | undefined
  let timer: number | undefined
  const start = () => {
    if (cancelled) {
      return
    }
    // Safari has no idle callback.
    if (typeof window.requestIdleCallback === 'function') {
      idle = window.requestIdleCallback(then, { timeout: 2000 })
    } else {
      timer = window.setTimeout(then, 200)
    }
  }
  if (document.readyState === 'complete') {
    start()
  } else {
    window.addEventListener('load', start, { once: true })
  }
  return () => {
    cancelled = true
    window.removeEventListener('load', start)
    if (idle !== undefined) {
      window.cancelIdleCallback(idle)
    }
    window.clearTimeout(timer)
  }
}
