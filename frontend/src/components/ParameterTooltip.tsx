import { Question } from '@phosphor-icons/react'
import { useState } from 'react'

interface ParameterTooltipProps {
  title: string
  body: string
  tip?: string
}

export function ParameterTooltip({ title, body, tip }: ParameterTooltipProps) {
  const [open, setOpen] = useState(false)

  return (
    <span
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center justify-center rounded-full p-0.5 transition-colors"
        style={{ color: 'var(--text-faint)' }}
        aria-label={`${title}说明`}
      >
        <Question size={14} />
      </button>
      {open && (
        <div
          className="absolute z-50 left-0 top-6 w-64 p-3 rounded-lg border text-xs leading-relaxed pointer-events-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-secondary)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          <div className="font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>
            {title}
          </div>
          <div>{body}</div>
          {tip && (
            <div
              className="mt-1.5 pt-1.5 border-t font-mono text-[11px]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--tok-cyan)' }}
            >
              {tip}
            </div>
          )}
        </div>
      )}
    </span>
  )
}
