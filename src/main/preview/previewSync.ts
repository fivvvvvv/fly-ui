import type { ProjectWorkspaceStore } from '../storage/projectWorkspaceStore'
import type { StaticPreviewServer } from './staticPreviewServer'

export function syncPreviewForProject(
  workspaceStore: ProjectWorkspaceStore,
  previewServer: StaticPreviewServer,
  projectId: string,
): void {
  const meta = workspaceStore.getProjectMeta(projectId)
  const items = workspaceStore.listArtboards(projectId)
  previewServer.activateProject(
    projectId,
    items.map((item) => ({
      artboardId: item.artboard.id,
      html: item.html,
      artifactTier: item.artboard.artifactTier,
      artboardDir: item.artboardDir ?? workspaceStore.getArtboardDir(projectId, item.artboard.id),
      tokens: meta?.tokens,
    })),
    { assetsDir: workspaceStore.getProjectAssetsDir(projectId) },
  )
}
