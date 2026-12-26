import type { FileTarget } from '../files/files.types';

export const ATTACHMENT_RULES = {
  mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  maxBytes: 5 * 1024 * 1024,
  maxFiles: 3,
} as const;

/** Fotos que el solicitante agrega después, junto a sus observaciones: el tope es por solicitud. */
const OBSERVATION_RULES = { ...ATTACHMENT_RULES, maxFiles: 20 } as const;

const TARGET: FileTarget = {
  entityType: 'request',
  table: 'requests',
  notFoundMessage: 'Solicitud no encontrada',
  collections: { attachments: ATTACHMENT_RULES, observations: OBSERVATION_RULES },
};

export const attachmentScope = (tenantId: string, id: string) => ({
  tenantId,
  target: TARGET,
  entityId: id,
  collection: 'attachments',
});

/** Cada foto guarda en `metadata.activityId` la observación a la que pertenece. */
export const observationScope = (tenantId: string, id: string) => ({
  ...attachmentScope(tenantId, id),
  collection: 'observations',
});
