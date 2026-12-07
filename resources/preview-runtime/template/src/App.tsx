import { Sparkles } from 'lucide-react'

export default function App() {
  return (
    <main className="min-h-screen p-6 flex items-center justify-center bg-[var(--proj-bg)] text-[var(--proj-text)]">
      <section
        data-fly-loc="App.tsx:6:6"
        data-el-kind="container"
        className="w-full max-w-md border border-[var(--proj-border)] bg-[var(--proj-surface)] p-6 shadow-sm"
        style={{ borderRadius: 'var(--proj-radius)' }}
      >
        <div className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--proj-accent)' }}>
          <Sparkles className="w-4 h-4" />
          <span data-fly-loc="App.tsx:12:10" data-el-kind="text" className="editable-text">
            Fly-UI App Runtime
          </span>
        </div>
        <h1 data-fly-loc="App.tsx:16:8" data-el-kind="text" className="mt-3 text-xl font-semibold">
          <span className="editable-text">Pre-warmed React 19 + Tailwind v4</span>
        </h1>
      </section>
    </main>
  )
}
