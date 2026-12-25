import { Component, type ErrorInfo, type ReactNode, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import App from './App'
import './index.css'

interface ErrorBoundaryState {
  error: Error | null
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      '[Fly-UI React ErrorBoundary]',
      error.message || String(error),
      error,
      info.componentStack ?? '',
    )
    window.dispatchEvent(
      new CustomEvent('app:render-error', {
        detail: {
          message: error.message || String(error),
          stack: error.stack,
          componentStack: info.componentStack ?? undefined,
        },
      }),
    )
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          data-fly-runtime-error="true"
          data-fly-error-kind="react"
          className="min-h-screen flex items-center justify-center p-6 bg-slate-950 text-slate-100"
        >
          <div className="w-full max-w-lg rounded-xl border border-red-400/40 bg-slate-900 p-5 shadow-xl">
            <div className="text-sm font-semibold text-red-300">Application Render Error</div>
            <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-200">
              {this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
            >
              Reload
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

const container = document.getElementById('root') as (HTMLElement & { __appRoot?: Root }) | null
if (container) {
  const root = container.__appRoot ?? createRoot(container)
  container.__appRoot = root
  root.render(
    <StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </StrictMode>,
  )
}
