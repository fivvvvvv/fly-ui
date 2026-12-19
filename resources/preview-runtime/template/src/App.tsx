import { Sparkles } from 'lucide-react'

export default function App() {
  return (
    <main className="min-h-screen p-6 flex items-center justify-center bg-[var(--proj-bg)] text-[var(--proj-text)]">
      <section
        className="w-full max-w-md border border-[var(--proj-border)] bg-[var(--proj-surface)] p-6 shadow-sm"
        style={{ borderRadius: 'var(--proj-radius)' }}
      >
        <div className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--proj-accent)' }}>
          <Sparkles className="w-4 h-4" />
          <span>Fly-UI App Runtime</span>
        </div>
        <h1 className="mt-3 text-xl font-semibold">
          Pre-warmed React 19 + Tailwind v4
        </h1>
      </section>
    </main>
  )
}
