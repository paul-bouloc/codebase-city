import styles from './how-it-works-art.module.css'

const TEXT = {
  url: 'github.com/fastapi/fastapi',
  build: 'Build the city',
}

/** Step 1: the field, drawn, with a repository in it. Inert: the real one is at the top. */
export function StepPaste() {
  return (
    <div className={styles.field}>
      <span className={styles.url}>{TEXT.url}</span>
      <span className={styles.button}>{TEXT.build}</span>
    </div>
  )
}

// A file's dependencies, as the analyzer reads them: dots in their language's colour.
const NODES = [
  { x: 168, y: 46, language: 'python' },
  { x: 236, y: 30, language: 'python' },
  { x: 262, y: 92, language: 'typescript' },
  { x: 206, y: 120, language: 'python' },
  { x: 250, y: 160, language: 'javascript' },
  { x: 176, y: 172, language: 'other' },
] as const

const EDGES = [
  [0, 1],
  [0, 3],
  [1, 2],
  [3, 2],
  [3, 4],
  [3, 5],
] as const

/** Step 2: a file becomes a graph. */
export function StepRead() {
  return (
    <svg className={styles.read} viewBox="0 0 300 200" role="presentation">
      <g className={styles.file}>
        <path d="M30 40h50l20 20v90H30z" />
        <path d="M80 40v20h20" className={styles.fold} />
        <path d="M44 80h40M44 96h44M44 112h30M44 128h38" className={styles.lines} />
      </g>
      <path d="M116 100h30m-8-7 8 7-8 7" className={styles.arrow} />
      {EDGES.map(([from, to]) => (
        <line
          key={`${from}-${to}`}
          x1={NODES[from].x}
          y1={NODES[from].y}
          x2={NODES[to].x}
          y2={NODES[to].y}
          className={styles.edge}
        />
      ))}
      {NODES.map(({ x, y, language }) => (
        <circle
          key={`${x}-${y}`}
          cx={x}
          cy={y}
          r={11}
          className={styles.node}
          data-language={language}
        />
      ))}
    </svg>
  )
}

/**
 * Step 3: a corner of the express city, rendered once by the engine and saved as WebP. A second
 * WebGL context for a thumbnail would cost more than it shows.
 */
export function StepTour() {
  return (
    <img
      className={styles.tour}
      src="/home/step-tour.webp"
      alt=""
      width={840}
      height={450}
      loading="lazy"
      decoding="async"
    />
  )
}
