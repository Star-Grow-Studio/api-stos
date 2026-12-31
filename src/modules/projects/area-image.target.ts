import type { FileTarget } from '../files/files.types';

export const AREA_IMAGE = 'cover';
export const AREA_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Imagen que identifica un área o subárea: una por área y aparte de la galería del proyecto. */
export const AREA_FILE_TARGET: FileTarget = {
  entityType: 'area',
  table: 'areas',
  writableWhen: 'EXISTS (SELECT 1 FROM projects p WHERE p.id = e.project_id AND p.archived_at IS NULL)',
  notFoundMessage: 'Área no encontrada',
  collections: {
    [AREA_IMAGE]: {
      mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxBytes: AREA_IMAGE_MAX_BYTES,
      maxFiles: 1,
    },
  },
};
