import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Las imágenes se cargan con `<img>`, que no puede enviar el token de sesión. Cada archivo se
 * entrega con una URL firmada y de corta vida (HMAC sobre id + expiración): sin la firma
 * correcta no hay acceso, y una URL filtrada caduca sola.
 */
@Injectable()
export class FileUrlSigner {
  private readonly secret: Buffer;
  private readonly ttlSeconds: number;

  constructor(config: ConfigService) {
    // Derivada del secreto JWT con una etiqueta propia: no sirve para firmar otra cosa.
    this.secret = createHmac('sha256', config.getOrThrow<string>('JWT_ACCESS_SECRET')).update('files-url').digest();
    this.ttlSeconds = config.get<number>('FILES_URL_TTL_SECONDS') ?? 900;
  }

  /** Ruta relativa a la raíz de la API (`files/:id/content?exp=…&sig=…`). */
  sign(fileId: string, now = Date.now()): string {
    const exp = Math.floor(now / 1000) + this.ttlSeconds;
    return `files/${fileId}/content?exp=${exp}&sig=${this.signature(fileId, exp)}`;
  }

  verify(fileId: string, exp: number, sig: string, now = Date.now()): boolean {
    if (!Number.isInteger(exp) || exp * 1000 < now) return false;
    const expected = Buffer.from(this.signature(fileId, exp), 'hex');
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private signature(fileId: string, exp: number): string {
    return createHmac('sha256', this.secret).update(`${fileId}.${exp}`).digest('hex');
  }
}
