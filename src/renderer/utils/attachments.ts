import type { PromptAttachmentChip } from '../stores/useAgentStore'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'))
    reader.readAsDataURL(file)
  })
}

export async function filesToAttachmentChips(
  files: FileList | File[],
): Promise<Array<Omit<PromptAttachmentChip, 'id'>>> {
  const list = Array.from(files)
  const chips: Array<Omit<PromptAttachmentChip, 'id'>> = []

  for (const file of list) {
    const lower = file.name.toLowerCase()
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/.test(lower)) {
      const dataUrl = await readFileAsDataUrl(file)
      chips.push({
        kind: 'image',
        label: `${file.name} · ${formatSize(file.size)}`,
        content: `[Reference Image: ${file.name} (${formatSize(file.size)})]`,
        previewDataUrl: dataUrl,
      })
    } else if (
      file.type.startsWith('text/') ||
      /\.(md|markdown|txt|json)$/.test(lower)
    ) {
      const content = await file.text()
      chips.push({
        kind: 'file',
        label: `${file.name} · ${formatSize(file.size)}`,
        content,
      })
    }
  }

  return chips
}
