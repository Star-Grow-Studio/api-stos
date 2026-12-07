import type { FileTarget } from '../files/files.types';

export const PROJECT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PROJECT_PHOTO_MAX_PER_REQUEST = 10;
export const PROJECT_PHOTOS = 'photos';

/** Los proyectos admiten fotos; un proyecto archivado ya no recibe cambios. */
export const PROJECT_FILE_TARGET: FileTarget = {
  entityType: 'project',
  table: 'projects',
  writableWhen: 'e.archived_at IS NULL',
  notFoundMessage: 'Proyecto no encontrado',
  collections: {
    [PROJECT_PHOTOS]: {
      mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxBytes: PROJECT_PHOTO_MAX_BYTES,
      maxFiles: 40,
    },
  },
};
