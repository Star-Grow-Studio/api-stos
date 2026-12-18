import type { FileTarget } from '../files/files.types';

export const ATTACHMENT_RULES = {
  mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  maxBytes: 5 * 1024 * 1024,
  maxFiles: 3,
} as const;

const TARGET: FileTarget = {
  entityType: 'request',
  table: 'requests',
  notFoundMessage: 'Solicitud no encontrada',
  collections: { attachments: ATTACHMENT_RULES },
};

export const attachmentScope = (tenantId: string, id: string) => ({
  tenantId,
  target: TARGET,
  entityId: id,
  collection: 'attachments',
});
