import React from 'react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../../stores/useProjectStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'

interface FocusArtboardRailProps {
  onFocusArtboard: (artboardId: string) => void
}

export const FocusArtboardRail: React.FC<FocusArtboardRailProps> = ({ onFocusArtboard }) => {
  const { t, i18n } = useTranslation()
  const currentProject = useProjectStore((s) => s.currentProject)
  const artboards = useProjectStore((s) => s.artboards)
  const setLayout = useWorkbenchStore((s) => s.setLayout)
  const isZh = i18n.language === 'zh'

  return (
    <aside className="focus-rail" data-testid="focus-artboard-rail">
      <div className="opt-row">
        <span className="opt-section-label">{t('rail_title')}</span>
        <span className="tag accent tabular">{t('rail_count', { count: artboards.length })}</span>
      </div>

      {artboards.map((ab) => (
        <button
          key={ab.id}
          type="button"
          className="rail-thumb-card"
          data-testid={`focus-rail-card-${ab.id}`}
          onClick={() => {
            setLayout('dock', { skipAutoFit: true })
            requestAnimationFrame(() => onFocusArtboard(ab.id))
          }}
        >
          <div className={`rail-mini-preview ${ab.themeMode}`}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 3,
                  background: 'var(--proj-accent)',
                  display: 'inline-block',
                }}
              />
              <span>{currentProject?.name ?? 'Fly-UI'}</span>
            </div>
            <div style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.25 }}>
              {isZh ? ab.title : ab.titleEn}
            </div>
            <div style={{ display: 'flex', gap: 5 }}>
              <span
                style={{
                  padding: '3px 7px',
                  borderRadius: 4,
                  background: 'var(--proj-accent)',
                  color: 'var(--accent-fg)',
                  fontSize: 9,
                  fontWeight: 600,
                }}
              >
                {ab.themeMode === 'dark' ? 'Darkroom' : 'Editorial'}
              </span>
              <span
                style={{
                  padding: '3px 7px',
                  borderRadius: 4,
                  border: '1px solid var(--border-swatch)',
                  fontSize: 9,
                }}
              >
                {ab.sourceFile.split('/').pop()}
              </span>
            </div>
          </div>
          <div className="opt-row">
            <strong>{isZh ? ab.title : ab.titleEn}</strong>
            <span style={{ color: 'var(--accent)', fontSize: 11 }}>{t('rail_enter_canvas')}</span>
          </div>
        </button>
      ))}
    </aside>
  )
}
