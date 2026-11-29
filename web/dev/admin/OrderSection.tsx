import { useState } from 'react'
import { ReorderList } from '../../src/ui/admin/ReorderList'
import { moveItem } from '../../src/ui/admin/reorder'
import styles from './AdminPage.module.css'
import { FEATURED } from './measure-samples'

export function OrderSection() {
  const [items, setItems] = useState(FEATURED)
  const [status, setStatus] = useState<string>()

  const onMove = (key: string, to: number) => {
    setItems((before) =>
      moveItem(
        before,
        before.findIndex((item) => item.key === key),
        to,
      ),
    )
    setStatus(`${key} moved to #${to + 1} · saved`)
  }

  return (
    <section className={styles.section} aria-labelledby="order-title">
      <h2 id="order-title" className="eyebrow-mono">
        Reorder list
      </h2>
      <div className={styles.card}>
        <p className={styles.hint}>
          Shown first in the gallery, in this order. Drag, or use the arrows. Star a city below to
          add it.
        </p>
        <ReorderList label="Featured order" items={items} onMove={onMove} status={status} />
      </div>
    </section>
  )
}
