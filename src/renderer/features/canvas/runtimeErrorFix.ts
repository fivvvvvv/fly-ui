import type { ArtifactTier, PreviewRuntimeErrorPayload } from '@shared/types/domain'
import { useAgentStore } from '../../stores/useAgentStore'

const MAX_FIX_INSTRUCTION_LEN = 1850
const SAFE_REL_SOURCE_RE = /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/

function isSafeRelativeSourceFile(raw: string | undefined): raw is string {
  if (!raw) return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('..') || trimmed.startsWith('/') || trimmed.includes('\\')) {
    return false
  }
  return SAFE_REL_SOURCE_RE.test(trimmed)
}

export function buildRuntimeErrorFixRequest(
  error: PreviewRuntimeErrorPayload,
  artifactTier?: ArtifactTier,
): { loc: string; instruction: string } {
  const fallbackFile =
    artifactTier === 'static'
      ? 'index.html'
      : error.kind === 'css'
        ? 'src/index.css'
        : 'src/App.tsx'
  const sourceFile = isSafeRelativeSourceFile(error.sourceFile) ? error.sourceFile.trim() : fallbackFile
  const line = typeof error.line === 'number' && Number.isFinite(error.line) && error.line > 0 ? Math.floor(error.line) : 1
  const col = typeof error.column === 'number' && Number.isFinite(error.column) && error.column > 0 ? Math.floor(error.column) : 1
  const loc = `${sourceFile}:${line}:${col}`

  const header = `Fix the preview ${error.kind} error at ${loc} while keeping the existing layout, visual style, and interactive behavior intact (must pass strict tsc --noEmit and use only react, react-dom, and valid lucide-react exports).`
  const messageBlock = `Error: ${error.message.trim().slice(0, 500)}`
  const parts = [header, messageBlock]

  let remaining = MAX_FIX_INSTRUCTION_LEN - parts.join('\n\n').length - 4
  if (error.componentStack && remaining > 80) {
    const compChunk = `Component Stack:\n${error.componentStack.trim().slice(0, Math.min(500, remaining - 20))}`
    parts.push(compChunk)
    remaining -= compChunk.length + 2
  }
  if (error.stack && remaining > 80) {
    const stackChunk = `Stack Trace:\n${error.stack.trim().slice(0, Math.max(0, remaining - 16))}`
    parts.push(stackChunk)
  }

  const instruction = parts.join('\n\n').slice(0, MAX_FIX_INSTRUCTION_LEN).trim()
  return { loc, instruction }
}

export async function dispatchRuntimeErrorFix(params: {
  projectId: string
  artboardId: string
  artifactTier?: ArtifactTier
  error: PreviewRuntimeErrorPayload
}): Promise<{ runId: string; code?: string }> {
  const { loc, instruction } = buildRuntimeErrorFixRequest(params.error, params.artifactTier)
  return useAgentStore
    .getState()
    .runScopedEdit(params.projectId, params.artboardId, loc, instruction)
}
