import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { CityEngine } from '../city/engine/city-engine'
import { cityCards } from '../city/interaction/city-cards'
import type { CameraView, CityHover, GuideLabel } from '../city/interaction/city-items'
import type { PortList } from '../city/interaction/open-port'
import { cityFromResult } from '../city/world/from-result'
import type { AnalysisResult } from '../data/generated/AnalysisResult'
import { truncatePath } from '../ui/display/truncate-path'
import { ToastProvider } from '../ui/feedback/ToastProvider'
import { ToastContext } from '../ui/feedback/toast-context'
import { useToast } from '../ui/feedback/use-toast'
import { AboutPanel } from './about/AboutPanel'
import { aboutData } from './about/about'
import styles from './CityScreen.module.css'
import { type CityAccount, type CityRepo, CityTopBar } from './CityTopBar'
import { CityView } from './CityView'
import { CameraControls } from './camera/CameraControls'
import { MapScale } from './camera/MapScale'
import { useCameraActions } from './camera/use-camera-actions'
import { githubTreeUrl } from './github-links'
import { localTourStorage, startsFirstTour, tourSeenKey } from './guide/first-tour'
import { GuideDock } from './guide/GuideDock'
import { GuideLabels } from './guide/GuideLabels'
import { type GuideState, isAnswer } from './guide/guide-state'
import { cycleOfFile } from './guide/questions/cycles'
import { analyzedFile } from './guide/questions/impact'
import { startRows } from './guide/questions/start'
import type { TourTarget } from './guide/tour/tour-spans'
import { useGuide } from './guide/use-guide'
import { useDriveKeys } from './keys/use-drive-keys'
import { useEscapeKey } from './keys/use-escape-key'
import { areaLabelTexts } from './labels/area-label-texts'
import { CityLegend } from './legend/CityLegend'
import { repoContents } from './legend/legend'
import { type LegendContent, legendContent } from './legend/legend-content'
import { indexResult } from './result-index'
import { SearchPalette, searchOptionId } from './search/SearchPalette'
import { buildSearchIndex } from './search/search-index'
import { useSearch } from './search/use-search'
import { hashOf, type ScreenSelection, type SharedCamera } from './selection/selection-hash'
import { useScreenSelection } from './selection/use-screen-selection'
import { useSelectionHash } from './selection/use-selection-hash'
import { type ImageStatus, SharePanel } from './share/SharePanel'
import { badgeMarkdown, latestHelp, type ShareView, shareHelp, shareLink } from './share/share-link'
import {
  afterFrame,
  cssDuration,
  downloadBlob,
  imageFileName,
  makeViewImage,
  oneAtATime,
} from './share/view-image-download'
import { FileSheet } from './sheets/file/FileSheet'
import { fileSheetData, symbolsByFile } from './sheets/file/file-sheet'
import { useFileCode } from './sheets/file/use-file-code'
import { FolderSheet } from './sheets/folder/FolderSheet'
import { folderSheetData } from './sheets/folder/folder-sheet'
import type { FileSheetData, FolderSheetData } from './sheets/sheet-data'
import { CityHoverCard } from './tooltips/CityHoverCard'
import { PortCard } from './tooltips/PortCard'
import type { Rect } from './tooltips/tooltip-placement'
import { useViewInset } from './use-view-inset'

const TEXT = {
  pathCopied: 'Path copied',
  linkCopied: 'Link copied',
  badgeCopied: 'Badge copied',
  copyFailed: 'Couldn’t copy to the clipboard',
  imageFailed: 'Couldn’t make the image. Try again.',
  missing: (path: string) => `${truncatePath(path, MISSING_PATH_CHARS)} isn’t in this version.`,
}

const ABOUT_ID = 'city-about'
const SHARE_ID = 'city-share'
/** A missing path in a toast: past this, its middle folders give way. */
const MISSING_PATH_CHARS = 48
const NO_NOTES: ReadonlyMap<string, string> = new Map()
/** Moving from sheet to sheet, the camera follows. */
const FLY = { fly: true }

type Sheet = { file: FileSheetData } | { folder: FolderSheetData }

interface CityScreenProps {
  result: AnalysisResult
  /** What the guide shows, when the caller keeps it (development); the screen's own otherwise. */
  guide?: GuideState
  onGuideChange?: (guide: GuideState) => void
  /** The shot the step `guide` opens on starts on, from 0 (development). */
  tourShot?: number
  /** The tour opens on its own the first time this browser sees the city (off in development). */
  firstTour?: boolean
  /** Where the logo leads. */
  homeHref?: string
  /** Who is signed in, null for a visitor; the bar shows Sign in when `onSignIn` is given. */
  account?: CityAccount | null
  onSignIn?: () => void
  /** Draw every frame and show the frame rate (development). */
  showStats?: boolean
  /** Called with the engine once it is mounted, and with null when it goes (development). */
  onEngine?: (engine: CityEngine | null) => void
}

/** The city of one analysis, full screen, with its interface over it. */
export function CityScreen(props: CityScreenProps) {
  // Inside the site, its toasts (sign-in, sign-out) and the city's share one stack.
  const siteToasts = useContext(ToastContext)
  return siteToasts ? (
    <Screen {...props} />
  ) : (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  )
}

function Screen({
  result,
  guide: guideState,
  onGuideChange,
  tourShot,
  firstTour = true,
  homeHref = '/',
  account = null,
  onSignIn,
  showStats = false,
  onEngine,
}: CityScreenProps) {
  const index = useMemo(() => indexResult(result), [result])
  const layout = useMemo(() => cityFromResult(result), [result])
  const cards = useMemo(() => cityCards(result), [result])
  const labelTexts = useMemo(() => areaLabelTexts(layout, result.repo.name), [layout, result])
  const symbols = useMemo(() => symbolsByFile(index), [index])
  const about = useMemo(() => aboutData(index), [index])
  const searchIndex = useMemo(() => buildSearchIndex(index), [index])
  const repo = useMemo<CityRepo>(
    () => ({
      owner: result.repo.owner,
      name: result.repo.name,
      commit: about.commit,
      githubUrl: githubTreeUrl(result.repo, result.sha),
    }),
    [result, about],
  )
  const toast = useToast()

  const [engine, setEngine] = useState<CityEngine | null>(null)
  const [hover, setHover] = useState<CityHover | null>(null)
  const [port, setPort] = useState<PortList | null>(null)
  const [view, setView] = useState<CameraView | null>(null)
  const [legend, setLegend] = useState<LegendContent | null>(null)
  const [legendExpanded, setLegendExpanded] = useState(false)
  // About and Share hang from the top bar: one at a time.
  const [popover, setPopover] = useState<'about' | 'share' | null>(null)
  const aboutOpen = popover === 'about'
  const shareOpen = popover === 'share'
  const [shareLatest, setShareLatest] = useState(false)
  const [guideLabels, setGuideLabels] = useState<readonly GuideLabel[]>([])
  const { selection, sheetOpen, setSheetOpen, openLine, choose, selectFromCity, openAtLine } =
    useScreenSelection(engine, index)

  const handleEngine = useCallback(
    (next: CityEngine | null) => {
      setEngine(next)
      onEngine?.(next)
    },
    [onEngine],
  )

  const guide = useGuide(engine, index, guideState, onGuideChange, tourShot)
  const { dispatch: guideDispatch } = guide
  // The user taking the camera, or sending it somewhere, pauses the tour: it no longer flies away.
  const pauseTour = useCallback(() => guideDispatch({ kind: 'pause' }), [guideDispatch])

  useEffect(() => {
    engine?.setListeners({
      hover: setHover,
      port: setPort,
      view: setView,
      select: selectFromCity,
      guideLabels: setGuideLabels,
      gesture: pauseTour,
    })
  }, [engine, selectFromCity, pauseTour])

  // The first time this browser sees the city, once it is there, the tour starts; asked once per
  // city, from the link it opened with, not after a selection is cleared.
  const seenKey = tourSeenKey(result.repo.owner, result.repo.name)
  const askedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!firstTour || !engine || askedFor.current === seenKey) {
      return
    }
    askedFor.current = seenKey
    const steps = result.tour.steps.length
    if (startsFirstTour(localTourStorage(), seenKey, window.location.hash, steps)) {
      guideDispatch({ kind: 'start' })
    }
  }, [firstTour, engine, seenKey, result, guideDispatch])

  useEffect(() => {
    engine?.showGuide(guide.shown?.paths ?? null)
  }, [engine, guide.shown])

  useEffect(() => {
    engine?.setAreaLabels(labelTexts)
  }, [engine, labelTexts])

  // The legend lists the ways the engine drew links: known once the city is loaded, which the
  // view's own effect does first (a new result is a new index).
  useEffect(() => {
    if (engine) {
      setLegend(legendContent(repoContents(index, engine.getLinkStats())))
    }
  }, [engine, index])

  // The camera of a shared link, once read: set once its sheet has taken its room (below).
  const [sharedCamera, setSharedCamera] = useState<SharedCamera | null>(null)
  useSelectionHash(engine, selection, choose, {
    isKnown: ({ kind, path }) =>
      (kind === 'file' ? index.fileAt(path) : index.folderAt(path)) !== undefined,
    onMissing: (path) => toast.show({ tone: 'info', title: TEXT.missing(path) }),
    onCamera: setSharedCamera,
  })

  const selectedFile = selection?.kind === 'file' ? selection.path : null
  const { codeOf, loadCode, openCode } = useFileCode(result, index, selectedFile)

  const sheet = useMemo<Sheet | null>(() => {
    if (!selection) {
      return null
    }
    if (selection.kind === 'file') {
      const file = fileSheetData(index, symbols, selection.path, codeOf(selection.path))
      return file ? { file } : null
    }
    const folder = folderSheetData(index, selection.path)
    return folder ? { folder } : null
  }, [selection, codeOf, index, symbols])
  // A closed sheet keeps its content while it slides out.
  const lastSheet = useRef<Sheet | null>(null)
  if (sheet) {
    lastSheet.current = sheet
  }
  const shownSheet = sheet ?? lastSheet.current
  const sheetShown = sheetOpen && sheet !== null

  const screen = useRef<HTMLElement>(null)
  useViewInset(engine, screen, sheetShown)
  // After the sheet's room: opening it would slide the camera off the view it was sent.
  useEffect(() => {
    if (engine && sharedCamera) {
      const { x, y, distance, azimuth, polar } = sharedCamera
      engine.lookAt(x, y, distance, azimuth, polar)
      setSharedCamera(null)
    }
  }, [engine, sharedCamera])

  // An answer frames what it shows beside the guide, once the selection of the address and the
  // room its sheet takes are known: again when the sheet comes or goes, the way of a dependent
  // rather than the whole answer if one is on show.
  const { answerFrame, chainFrame } = guide
  const shownChain = useRef(chainFrame)
  shownChain.current = chainFrame
  // biome-ignore lint/correctness/useExhaustiveDependencies: again when the sheet's room changes
  useEffect(() => {
    const frame = shownChain.current ?? answerFrame
    if (frame) {
      engine?.frameAll(frame)
    }
  }, [engine, answerFrame, sheetShown])

  // The way a dependent reaches the file asked about, once asked, is framed beside the guide.
  useEffect(() => {
    if (chainFrame) {
      engine?.frameAll(chainFrame)
    }
  }, [engine, chainFrame])

  const portOpen = port !== null
  const closePopover = useCallback(() => setPopover(null), [])
  const closeSheet = useCallback(() => setSheetOpen(false), [setSheetOpen])
  const clearSelection = useCallback(() => choose(null), [choose])
  const foldGuide = useCallback(() => guideDispatch({ kind: 'fold' }), [guideDispatch])
  // From the list of dependents, back to the impact's answer; from a pair's imports, back to the
  // pairs; from an answer, to the questions.
  const listed = guide.state.mode === 'impact' && guide.state.list === true
  const pairListed =
    guide.state.mode === 'layers' && guide.state.imports === true ? guide.state.pair : undefined
  const leaveAnswer = useCallback(
    () =>
      guideDispatch(
        pairListed !== undefined
          ? { kind: 'layers', pair: pairListed }
          : { kind: listed ? 'answer' : 'questions' },
      ),
    [guideDispatch, listed, pairListed],
  )
  useEscapeKey(
    engine,
    {
      portOpen,
      popoverOpen: popover !== null,
      sheetShown,
      hasSelection: selection !== null,
      guideOpen: guide.state.mode !== 'folded',
      answerOpen: isAnswer(guide.state.mode),
    },
    closePopover,
    closeSheet,
    clearSelection,
    foldGuide,
    leaveAnswer,
  )

  // What depends on a file: the file asked about is the selection.
  const askImpact = (path: string | null) => {
    guideDispatch({ kind: 'impact', file: path })
    if (path !== null && selectedFile !== path) {
      choose({ kind: 'file', path })
    }
  }
  // How a file reaches another: the selection stays where it is. Asked from a file, the field it
  // goes to takes the focus.
  const askRoute = (from: string | null, to: string | null) =>
    guideDispatch({ kind: 'route', from, to })
  const [routeAsked, setRouteAsked] = useState(0)
  const askRouteFrom = (from: string | null) => {
    askRoute(from, null)
    setRouteAsked((asked) => asked + 1)
  }
  // Where the cycles are: the selected file's, if it is in one, or else the biggest.
  const askCycles = (file: string | null) => {
    const at = file === null ? undefined : index.fileAt(file)
    const cycle = at === undefined ? null : cycleOfFile(guide.cycles, at)
    guideDispatch({ kind: 'cycles', cycle: cycle ?? (guide.cycles.cycles.length > 0 ? 0 : null) })
  }
  const analyzedSelection =
    selectedFile !== null && analyzedFile(index, selectedFile) ? selectedFile : null

  // Another selection, or none, ends an answer: a file other than the one an impact is about, or
  // than those of a route. An empty answer leaves the selection be.
  const { state: guideNow, route } = guide
  const answerKeeps = (path: string | null) => {
    switch (guideNow.mode) {
      case 'impact':
        return guideNow.file === undefined || path === guideNow.file
      case 'route': {
        const { from, to } = guideNow
        if (from === undefined && to === undefined) {
          return true
        }
        const stops = route?.kind === 'found' ? route.files : []
        return (
          path !== null &&
          (path === from || path === to || stops.some((file) => index.filePaths[file] === path))
        )
      }
      case 'begin':
        // A place to start is chosen from the list: only something the answer does not show
        // ends it.
        return (
          path === null ||
          guide.shown?.paths.files.includes(path) === true ||
          startRows(guide.start).some((row) => row.path === path)
        )
      case 'isolated': {
        // An isolated file is chosen from the list: anything else selected ends the answer.
        const file = path === null ? undefined : index.fileAt(path)
        return (
          path === null ||
          (file !== undefined &&
            guide.isolated.islands.some((island) => island.files.includes(file)))
        )
      }
      case 'layers': {
        // A pair needs no selection: only a file it does not show ends the answer.
        const file = path === null ? undefined : index.fileAt(path)
        if (path === null || !guide.pair) {
          return true
        }
        return guide.pair.imports.some(
          (each) =>
            each.from === file ||
            ('file' in each.to
              ? each.to.file === file
              : index.result.files.dir[file ?? -1] === each.to.dir),
        )
      }
      case 'cycles':
        // A cycle needs no selection: only a file outside it ends the answer.
        if (path === null || !guide.cycle) {
          return true
        }
        return guide.cycle.members.includes(index.fileAt(path) ?? -1)
      default:
        return true
    }
  }
  const selectionPath = selection?.path ?? null
  const shownSelection = useRef(selectionPath)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of selection is heard
  useEffect(() => {
    if (shownSelection.current === selectionPath) {
      return
    }
    shownSelection.current = selectionPath
    if (!answerKeeps(selectionPath)) {
      guideDispatch({ kind: 'questions' })
    } else if (guideNow.mode === 'isolated' && selectionPath !== null) {
      // An isolated file selected in the city becomes the active one: one file in ink.
      guideDispatch({ kind: 'isolated', file: selectionPath })
    }
  }, [selectionPath, guideDispatch])
  // Going on to another pair of islands, or another cycle, lets go of a selection it does not
  // hold: the file stays selected only while the answer on show has it.
  const shownPart = useRef<object | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another pair or cycle is heard
  useEffect(() => {
    const part = guide.pair ?? guide.cycle
    const before = shownPart.current
    shownPart.current = part
    if (before !== null && part !== null && part !== before && !answerKeeps(selectionPath)) {
      choose(null)
    }
  }, [guide.pair, guide.cycle])

  // The user asks for a file or a folder (search, sheet, chip): the camera flies there.
  const flyTo = (next: ScreenSelection) => {
    pauseTour()
    choose(next, FLY)
  }

  const cameraAction = useCameraActions(engine)
  useDriveKeys(engine)

  // Flies to what was found and selects it.
  const search = useSearch(searchIndex, (hit) => {
    if (hit.kind === 'symbol') {
      flyTo({ kind: 'file', path: hit.file })
      openAtLine(hit.file, hit.line)
    } else {
      flyTo({ kind: hit.kind === 'file' ? 'file' : 'dir', path: hit.path })
    }
  })

  // The repository's page, which the badge always points at.
  const repoPage = useMemo(
    () => ({ origin: window.location.origin, owner: result.repo.owner, repo: result.repo.name }),
    [result],
  )
  const badge = useMemo(() => badgeMarkdown(repoPage), [repoPage])
  // The view on show, as a link keeps it: read when asked, the camera being where it is now.
  const shareView = (): ShareView => ({
    ...repoPage,
    sha: result.sha,
    selection,
    camera: engine?.getPose() ?? null,
  })
  const toggleShare = () => {
    if (!shareOpen) {
      setShareLatest(false)
    }
    setPopover(shareOpen ? null : 'share')
  }
  // The field follows the opening, the switch, the selection and the camera's coarse moves
  // (`view`); its focus and a copy read the camera afresh, so what is copied is what it shows.
  // Kept while closed: the panel fades out whole.
  const [shownLink, setShownLink] = useState('')
  const freshLink = () => {
    const link = shareLink(shareView(), shareLatest)
    setShownLink(link)
    return link
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when these change
  useEffect(() => {
    setShownLink(shareLink(shareView(), shareLatest))
  }, [shareOpen, shareLatest, selection, view, engine])

  const copy = (text: string, title: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.show({ tone: 'success', title }),
      () => toast.show({ tone: 'error', title: TEXT.copyFailed }),
    )
  }
  // The picture of the view, one at a time; the button shows it is being made first, as drawing
  // it holds the page a moment.
  const [imageStatus, setImageStatus] = useState<ImageStatus>('idle')
  const makeImage = useMemo(
    () =>
      oneAtATime(async () => {
        if (!engine) {
          return
        }
        await makeViewImage({
          // `done` or `failed` say where it ends, right after the button is freed.
          busy: (busy) => {
            if (busy) {
              setImageStatus('busy')
            }
          },
          // The busy label fades in: drawing the picture before it has would freeze it unseen.
          shown: () =>
            afterFrame(
              cssDuration(
                getComputedStyle(document.documentElement).getPropertyValue('--duration-base'),
              ),
            ),
          capture: () => engine.captureImage(),
          save: (image) =>
            downloadBlob(image, imageFileName(result.repo.owner, result.repo.name, result.sha)),
          done: () => setImageStatus('done'),
          failed: () => {
            setImageStatus('idle')
            toast.show({ tone: 'error', title: TEXT.imageFailed })
          },
        })
      }),
    [engine, result, toast],
  )
  const linkTo = (next: ScreenSelection) => {
    const { origin, pathname, search } = window.location
    return `${origin}${pathname}${search}${hashOf(next)}`
  }

  // A chip of the tour selects what it names and flies there; the islands of a package it frames.
  const showTarget = (target: TourTarget) => {
    switch (target.kind) {
      case 'file':
        flyTo({ kind: 'file', path: target.path })
        break
      case 'folder':
        flyTo({ kind: 'dir', path: target.path })
        break
      case 'islands': {
        const [only] = target.folders
        if (only !== undefined && target.folders.length === 1) {
          flyTo({ kind: 'dir', path: only })
        } else {
          pauseTour()
          engine?.frameAll(target.folders)
        }
        break
      }
      case 'next':
        guide.dispatch({ kind: 'next' })
        break
    }
  }

  // The sheet's "show it": the answer on that file's cycle.
  const showCycle = () => askCycles(selectedFile)

  // Cards keep out of the open sheet, wherever the CSS puts it: read at each render, which every
  // move of the pointer makes.
  const sheetBox = useRef<HTMLDivElement>(null)
  const box = sheetShown ? sheetBox.current?.getBoundingClientRect() : undefined
  const obstacles: Rect[] = box
    ? [{ x: box.left, y: box.top, width: box.width, height: box.height }]
    : []
  const besideSheet = (base: string | undefined) =>
    sheetShown ? `${base} ${styles.besideSheet}` : base

  return (
    <main ref={screen} className={styles.screen} data-over-city="">
      <CityView layout={layout} showStats={showStats} onEngine={handleEngine} />
      {(guide.shown || guide.impact || guide.route?.kind === 'found') && (
        <GuideLabels
          labels={guideLabels}
          notes={guide.shown?.notes ?? NO_NOTES}
          impact={
            guide.impact && {
              path: index.filePaths[guide.impact.file] ?? '',
              dependents: guide.impact.dependents.length,
            }
          }
          route={guide.route?.kind === 'found' ? guide.answerFrame : null}
        />
      )}

      <div className={styles.topBar}>
        <CityTopBar
          repo={repo}
          homeHref={homeHref}
          account={account}
          onSignIn={onSignIn}
          aboutOpen={aboutOpen}
          onAboutToggle={() => setPopover(aboutOpen ? null : 'about')}
          aboutPanelId={ABOUT_ID}
          shareOpen={shareOpen}
          onShareToggle={toggleShare}
          sharePanelId={SHARE_ID}
          searchValue={search.query}
          onSearchChange={search.changeQuery}
          searchExpanded={search.paletteShown && search.options.length > 0}
          searchListboxId={search.listboxId}
          searchActiveDescendant={searchOptionId(search.listboxId, search.active)}
          searchInputRef={search.inputRef}
          onSearchKeyDown={search.handleKey}
          onSearchClick={() => search.setFocused(true)}
          onSearchFocus={() => {
            search.setFocused(true)
            if (shareOpen) {
              setPopover(null)
            }
          }}
          onSearchBlur={() => search.setFocused(false)}
          searchPalette={
            search.paletteShown && (
              <SearchPalette
                id={search.listboxId}
                query={search.shownQuery}
                results={search.results}
                active={search.active}
                suggestion={search.suggestion}
                onActiveChange={search.setActive}
                onChoose={search.chooseHit}
                onSuggest={(name) => {
                  search.changeQuery(name)
                  // The suggestion goes with the empty results: the field takes the focus back.
                  search.inputRef.current?.focus()
                }}
              />
            )
          }
        />
      </div>

      {legend && (
        <div className={styles.legend}>
          <CityLegend
            content={legend}
            expanded={legendExpanded}
            onExpandedChange={setLegendExpanded}
          />
        </div>
      )}

      {/* With a sheet open, the camera and the scale slide left of it. */}
      <div className={besideSheet(styles.camera)}>
        <CameraControls
          bearing={view?.bearing ?? 0}
          topView={view?.topView ?? false}
          onAction={cameraAction}
        />
      </div>
      {view && (
        <div className={besideSheet(styles.scale)}>
          <MapScale files={view.scaleFiles} />
        </div>
      )}

      {/* The sheet stays in the page so it can slide out. */}
      <div ref={sheetBox} className={styles.sheet}>
        {shownSheet && 'file' in shownSheet && (
          <FileSheet
            open={sheetShown}
            file={shownSheet.file}
            onClose={closeSheet}
            onOpenFolder={(path) => flyTo({ kind: 'dir', path })}
            onSelectFile={(path) => flyTo({ kind: 'file', path })}
            onShowCycle={showCycle}
            onCopyPath={() => copy(shownSheet.file.path, TEXT.pathCopied)}
            onCopyLink={() =>
              copy(linkTo({ kind: 'file', path: shownSheet.file.path }), TEXT.linkCopied)
            }
            onRetryCode={() => {
              if (selectedFile) {
                loadCode(selectedFile)
              }
            }}
            onOpenCode={openCode}
            onShowImpact={() => askImpact(shownSheet.file.path)}
            onFindPath={() => askRouteFrom(shownSheet.file.path)}
            openLine={openLine?.path === shownSheet.file.path ? openLine : undefined}
          />
        )}
        {shownSheet && 'folder' in shownSheet && (
          <FolderSheet
            open={sheetShown}
            folder={shownSheet.folder}
            onClose={closeSheet}
            onOpenFolder={(path) => flyTo({ kind: 'dir', path })}
            onSelectFile={(path) => flyTo({ kind: 'file', path })}
            onCopyLink={() =>
              copy(linkTo({ kind: 'dir', path: shownSheet.folder.path }), TEXT.linkCopied)
            }
          />
        )}
      </div>

      <div className={styles.guide}>
        <GuideDock
          state={guide.state}
          dispatch={guide.dispatch}
          length={guide.length}
          text={guide.text}
          steps={guide.steps}
          repoName={result.repo.name}
          onChip={showTarget}
          impact={guide.impact}
          searchIndex={searchIndex}
          onAskImpact={() => askImpact(analyzedSelection)}
          onImpactFile={askImpact}
          dependents={guide.dependents}
          onOpenDependent={(path) => flyTo({ kind: 'file', path })}
          route={guide.route}
          filePaths={index.filePaths}
          onAskRoute={() => askRouteFrom(analyzedSelection)}
          onRouteFiles={askRoute}
          // The route is framed already, and framed again beside the sheet that opens: no
          // flight of its own.
          routeAsked={routeAsked}
          onRouteStop={(path) => choose({ kind: 'file', path })}
          cycles={guide.cycles}
          onAskCycles={() => askCycles(selectedFile)}
          // Framed with its cycle already, like a stop of a route.
          onCycleFile={(path) => choose({ kind: 'file', path })}
          start={guide.start}
          onStartOpen={(row) => flyTo({ kind: row.folder ? 'dir' : 'file', path: row.path })}
          isolated={guide.isolated}
          fileLengths={index.result.files.lines}
          onIsolatedOpen={(path) => flyTo({ kind: 'file', path })}
          layers={guide.layers}
          folderPaths={index.folderPaths}
          onLayersOpen={(path) => flyTo({ kind: 'file', path })}
        />
      </div>

      <div className={styles.about}>
        <AboutPanel id={ABOUT_ID} open={aboutOpen} about={about} onClose={closePopover} />
      </div>

      <div className={styles.share}>
        <SharePanel
          id={SHARE_ID}
          open={shareOpen}
          link={shownLink}
          help={shareHelp(selection, result.repo.name)}
          latest={shareLatest}
          onLatestChange={setShareLatest}
          latestHelp={latestHelp(shareLatest, result.sha)}
          badge={badge}
          badgeSrc="/badge.svg"
          onLinkFocus={freshLink}
          onCopyLink={() => copy(freshLink(), TEXT.linkCopied)}
          onCopyBadge={() => copy(badge, TEXT.badgeCopied)}
          onDownloadImage={() => void makeImage()}
          imageStatus={imageStatus}
          onClose={closePopover}
        />
      </div>

      {port
        ? port.pointer && (
            <PortCard
              {...port}
              pointer={port.pointer}
              obstacles={obstacles}
              onFocusLink={(link) => engine?.focusPortLink(link)}
            />
          )
        : hover && <CityHoverCard hover={hover} cards={cards} obstacles={obstacles} />}
    </main>
  )
}
