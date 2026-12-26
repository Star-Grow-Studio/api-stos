import type { ImageMime } from './image-sniffer';

/** Reglas de una colección de archivos (p. ej. `photos`) dentro de un tipo de entidad. */
export interface CollectionRules {
  readonly mimeTypes: readonly ImageMime[];
  readonly maxBytes: number;
  /** Máximo de archivos de la colección por entidad. */
  readonly maxFiles: number;
}

/**
 * Registro de un tipo de entidad que admite archivos. Añadir un flujo nuevo
 * (asignaciones, hallazgos…) es declarar uno de estos: no requiere migración.
 */
export interface FileTarget {
  readonly entityType: string;
  /** Tabla de la entidad dueña. Valor fijo del registro, nunca proviene del cliente. */
  readonly table: string;
  /** Condición SQL (alias `e`) para permitir escrituras, p. ej. `e.archived_at IS NULL`. */
  readonly writableWhen?: string;
  readonly notFoundMessage: string;
  readonly collections: Readonly<Record<string, CollectionRules>>;
}

/** Datos descriptivos propios de cada caso de uso (área, descripción, GPS…). */
export type FileMetadata = Record<string, string>;

export interface FileView {
  id: string;
  entityType: string;
  entityId: string;
  collection: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  metadata: FileMetadata;
  uploadedBy: string | null;
  createdAt: Date;
  /** URL firmada y temporal, relativa a la raíz de la API. */
  url: string;
}

/** Subconjunto de lo que entrega multer (no depende de `@types/multer`). */
export interface UploadedFileLike {
  originalname: string;
  buffer: Buffer;
  size: number;
}

/** Cuándo se tomó una evidencia (alias `f`): sin conexión, llega mucho después de tomarla. */
export const TAKEN_AT = `coalesce((f.metadata->>'capturedAt')::timestamptz, f.created_at)`;
