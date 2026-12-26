import type { FilesService } from '../files/files.service';
import { observationScope } from './attachments';

export interface ObservationPhoto {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
}

/** Fotos de las observaciones de una solicitud, agrupadas por la actividad a la que pertenecen. */
export async function observationPhotos(
  files: FilesService,
  tenantId: string,
  requestId: string,
): Promise<Map<string, ObservationPhoto[]>> {
  const byActivity = new Map<string, ObservationPhoto[]>();
  for (const f of await files.list(observationScope(tenantId, requestId))) {
    const key = f.metadata.activityId ?? '';
    const photo = { id: f.id, name: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, url: f.url };
    byActivity.set(key, [...(byActivity.get(key) ?? []), photo]);
  }
  return byActivity;
}
