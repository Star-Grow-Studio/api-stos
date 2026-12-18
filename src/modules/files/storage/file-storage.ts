/** Puerto de almacenamiento: el resto del sistema no sabe si los archivos van a disco o a un bucket. */
export abstract class FileStorage {
  abstract put(key: string, data: Buffer): Promise<void>;
  abstract read(key: string): Promise<Buffer>;
  /** Idempotente: borrar algo que no existe no es un error. */
  abstract remove(key: string): Promise<void>;
}
