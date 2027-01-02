import './Segmented.css'
import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useGlide } from '../theme/motion.ts'
import { cx } from './cx.ts'

export interface Choice<T> {
  value: T
  label: ReactNode
  /** what it is called, where the label is a picture */
  name?: string
  disabled?: boolean
  tip?: string
  /** of one that comes and goes, whether it is gone: its room opens and closes, and it fades */
  away?: boolean
}
export interface SegmentedProps<T> {
  value: T
  options: readonly Choice<T>[]
  onChange?: ((value: T) => void) | undefined
  label: string
  /** `bar` on the ground, `panel` on a panel, `card` across a card, `accent` for what a page is about: its choice in the accent */
  look?: 'bar' | 'panel' | 'card' | 'accent'
  style?: CSSProperties
}
/** One of a few, all in sight. Arrows move, as in a group of radio buttons. */
export function Segmented<T extends string | number>({ value, options, onChange, label, look = 'bar', style }: SegmentedProps<T>) {
  const box = useRef<HTMLDivElement>(null)
  useGlide(box, ':scope>.sel', [{ of: '::before', sized: 'both' }])
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const open = options.filter((o) => !o.disabled && !o.away)
    const next = open[(open.findIndex((o) => o.value === value) + d + open.length) % open.length]
    if (!next) return
    onChange?.(next.value)
    e.currentTarget.querySelectorAll<HTMLElement>('.sg')[options.indexOf(next)]?.focus()
  }
  return (
    <div ref={box} data-part="segmented" className={cx('seg', look === 'panel' && 'small', look === 'card' && 'wide', look === 'accent' && 'acc')} role="radiogroup" aria-label={label} onKeyDown={keys} style={style}>
      {options.map((o) => (
        <button
          // where none is chosen, the first that can be is the one Tab reaches
          key={o.value} type="button" role="radio" aria-label={o.name} aria-checked={o.value === value} tabIndex={o.value === value || (!options.some((x) => x.value === value && !x.away) && o === options.find((x) => !x.disabled && !x.away)) ? 0 : -1} disabled={o.disabled} data-tip={o.tip}
          {...(o.away && { inert: true, 'aria-hidden': true })} className={cx('sg', o.value === value && 'sel', o.away !== undefined && 'comes', o.away === false && 'on')} data-value={o.value} onClick={() => onChange?.(o.value)}
        >
          {o.away === undefined ? o.label : <span>{o.label}</span>}
        </button>
      ))}
    </div>
  )
}
