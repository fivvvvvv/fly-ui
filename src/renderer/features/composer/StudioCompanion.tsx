import React from 'react'
import { useTranslation } from 'react-i18next'
import type { CompanionMood, CompanionSpecies } from '@shared/constants/workbench'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useWorkbenchStore } from '../../stores/useWorkbenchStore'
import { formatShortcut } from '../../utils/shortcuts'

const SwiftSprite: React.FC<{ mood: CompanionMood }> = ({ mood }) => {
  const isWorking = mood === 'working'
  const isHappy = mood === 'happy'
  const isIdle = mood === 'idle'
  const isError = mood === 'error'
  const isWarn = mood === 'warn'

  return (
    <svg
      className="companion-sprite"
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="6" y="2" width="3" height="1" fill="#60A5FA" />
      <rect x="5" y="3" width="6" height="2" fill="#3B82F6" />
      <rect x="4" y="5" width="8" height="4" fill="#2563EB" />
      <rect x="6" y="7" width="5" height="5" fill="#F4F4F5" />
      <rect x="2" y={isWorking ? 5 : 7} width="4" height="4" fill="#1D4ED8" />
      <rect x="1" y={isWorking ? 4 : 8} width="2" height="2" fill="#60A5FA" />
      <rect x="12" y="6" width="2" height="2" fill="#F59E0B" />
      <rect x="2" y="11" width="3" height="2" fill="#1E40AF" />
      <rect x="4" y="9" width="7" height="4" fill="#2563EB" />
      <rect x="6" y="9" width="4" height="4" fill="#F4F4F5" />
      <rect x="6" y="13" width="1" height="2" fill="#F59E0B" />
      <rect x="9" y="13" width="1" height="2" fill="#F59E0B" />
      {isWorking ? (
        <>
          <rect x="7" y="5" width="4" height="2" fill="#06B6D4" />
          <rect x="8" y="5" width="1" height="1" fill="#FFFFFF" />
          <rect x="10" y="5" width="1" height="1" fill="#FFFFFF" />
        </>
      ) : isIdle ? (
        <rect x="8" y="6" width="2" height="1" fill="#0F172A" />
      ) : (
        <>
          <rect x="8" y="5" width="2" height="2" fill="#0F172A" />
          <rect x="8" y="5" width="1" height="1" fill="#FFFFFF" />
        </>
      )}
      {isHappy && (
        <>
          <rect x="12" y="2" width="1" height="2" fill="#10B981" />
          <rect x="13" y="3" width="1" height="1" fill="#10B981" />
          <rect x="14" y="1" width="1" height="2" fill="#10B981" />
        </>
      )}
      {isIdle && (
        <>
          <rect x="13" y="2" width="2" height="1" fill="#94A3B8" opacity="0.7" />
          <rect x="13" y="3" width="1" height="1" fill="#94A3B8" opacity="0.5" />
        </>
      )}
      {(isError || isWarn) && (
        <>
          <rect x="13" y="1" width="1" height="3" fill={isError ? '#F43F5E' : '#F59E0B'} />
          <rect x="13" y="5" width="1" height="1" fill={isError ? '#F43F5E' : '#F59E0B'} />
        </>
      )}
    </svg>
  )
}

const CatSprite: React.FC<{ mood: CompanionMood }> = ({ mood }) => {
  const isWorking = mood === 'working'
  const isHappy = mood === 'happy'
  const isIdle = mood === 'idle'
  const isError = mood === 'error'
  const isWarn = mood === 'warn'

  return (
    <svg
      className="companion-sprite"
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="3" y="2" width="2" height="2" fill="#8B5CF6" />
      <rect x="10" y="2" width="2" height="2" fill="#8B5CF6" />
      <rect x="4" y="3" width="1" height="1" fill="#F472B6" />
      <rect x="10" y="3" width="1" height="1" fill="#F472B6" />
      <rect x="3" y="4" width="9" height="5" fill="#7C3AED" />
      <rect x="4" y="9" width="8" height="4" fill="#6D28D9" />
      <rect x="6" y="10" width="4" height="3" fill="#EDE9FE" />
      <rect x="12" y={isWorking ? 7 : 9} width="2" height="3" fill="#8B5CF6" />
      <rect x="13" y={isWorking ? 6 : 8} width="2" height="2" fill="#A78BFA" />
      <rect x="5" y="13" width="2" height="2" fill="#EDE9FE" />
      <rect x="9" y="13" width="2" height="2" fill="#EDE9FE" />
      {isWorking ? (
        <>
          <rect x="4" y="6" width="7" height="2" fill="#06B6D4" />
          <rect x="5" y="6" width="1" height="1" fill="#FFFFFF" />
          <rect x="9" y="6" width="1" height="1" fill="#FFFFFF" />
        </>
      ) : isIdle ? (
        <>
          <rect x="5" y="6" width="2" height="1" fill="#1E1B4B" />
          <rect x="9" y="6" width="2" height="1" fill="#1E1B4B" />
        </>
      ) : (
        <>
          <rect x="5" y="5" width="2" height="2" fill="#FEF08A" />
          <rect x="9" y="5" width="2" height="2" fill="#FEF08A" />
          <rect x="5" y="5" width="1" height="1" fill="#1E1B4B" />
          <rect x="9" y="5" width="1" height="1" fill="#1E1B4B" />
        </>
      )}
      {isHappy && (
        <>
          <rect x="13" y="2" width="1" height="2" fill="#10B981" />
          <rect x="14" y="1" width="1" height="2" fill="#10B981" />
        </>
      )}
      {(isError || isWarn) && (
        <>
          <rect x="13" y="1" width="1" height="3" fill={isError ? '#F43F5E' : '#F59E0B'} />
          <rect x="13" y="5" width="1" height="1" fill={isError ? '#F43F5E' : '#F59E0B'} />
        </>
      )}
    </svg>
  )
}

export const StudioCompanion: React.FC = () => {
  const { t } = useTranslation()
  const visible = useSettingsStore((s) => s.preferences.companionVisible)
  const species = useSettingsStore((s) => s.preferences.companionSpecies)
  const platform = useSettingsStore((s) => s.runtime.platform)
  const cycleSpecies = useSettingsStore((s) => s.cycleCompanionSpecies)
  const toggleVisible = useSettingsStore((s) => s.toggleCompanionVisible)

  const mood = useWorkbenchStore((s) => s.companionMood)
  const bubble = useWorkbenchStore((s) => s.companionBubble)
  const setCompanionMood = useWorkbenchStore((s) => s.setCompanionMood)
  const showToast = useWorkbenchStore((s) => s.showToast)

  if (!visible) return null

  const defaultBubble = t('companion_default_bubble')

  const handleToggleSpecies = async () => {
    const next: CompanionSpecies = await cycleSpecies()
    setCompanionMood(
      'happy',
      next === 'swift' ? t('companion_switched_swift') : t('companion_switched_cat'),
      2600,
    )
  }

  const handleContextMenu = async (e: React.MouseEvent) => {
    e.preventDefault()
    await toggleVisible()
    showToast(t('toast_companion_hidden', { shortcut: formatShortcut(platform, 'mod+k') }))
  }

  const stateClass =
    mood === 'working'
      ? 'state-working'
      : mood === 'happy'
        ? 'state-happy'
        : mood === 'error'
          ? 'state-error'
          : mood === 'warn'
            ? 'state-warn'
            : ''

  return (
    <button
      type="button"
      className={`companion-perch ${stateClass}`}
      onClick={handleToggleSpecies}
      onContextMenu={handleContextMenu}
      aria-label="Studio Companion"
      data-testid="studio-companion"
      data-mood={mood}
    >
      {species === 'swift' ? <SwiftSprite mood={mood} /> : <CatSprite mood={mood} />}
      <span className={`companion-bubble ${bubble ? 'visible' : ''}`}>
        {bubble || defaultBubble}
      </span>
    </button>
  )
}
