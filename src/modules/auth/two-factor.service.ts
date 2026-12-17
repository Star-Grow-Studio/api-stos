import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { toDataURL } from 'qrcode';
import { DataSource } from 'typeorm';

import { matchStep, newSecret } from './totp';

const RECOVERY_CODES = 8;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const normalize = (code: string) => code.replace(/[\s-]/g, '').toLowerCase();

@Injectable()
export class TwoFactorService {
  private readonly key: Buffer;
  private readonly challengeSecret: string;
  private readonly appName: string;

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    const secret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.key = createHash('sha256').update(`totp:${secret}`).digest();
    // Distinto al de acceso: el reto nunca sirve como sesión.
    this.challengeSecret = `${secret}:2fa`;
    this.appName = config.getOrThrow<string>('APP_NAME');
  }

  async status(userId: string) {
    const row = await this.row(userId);
    return { enabled: !!row.enabledAt, recoveryCodesLeft: row.enabledAt ? row.recovery.length : 0 };
  }

  async setup(userId: string, password: string) {
    const row = await this.row(userId);
    await this.assertPassword(row.passwordHash, password);
    if (row.enabledAt) throw new BadRequestException('La verificación en dos pasos ya está activa');
    const secret = newSecret();
    await this.dataSource.query(`UPDATE users SET totp_secret = $2 WHERE id = $1`, [userId, this.encrypt(secret)]);
    const uri =
      `otpauth://totp/${encodeURIComponent(`${this.appName}:${row.email}`)}` +
      `?secret=${secret}&issuer=${encodeURIComponent(this.appName)}`;
    return { secret, qr: await toDataURL(uri, { margin: 1, width: 200 }) };
  }

  /** Confirma con un primer código y entrega los de respaldo, que solo se ven esta vez. */
  async enable(userId: string, code: string) {
    const row = await this.row(userId);
    if (row.enabledAt || !row.secret) throw new BadRequestException('Primero genera el código QR');
    const step = matchStep(this.decrypt(row.secret), normalize(code));
    if (step === null) throw new BadRequestException('El código no es correcto. Revisa la hora de tu teléfono.');
    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => randomBytes(5).toString('hex'));
    await this.dataSource.query(
      `UPDATE users SET totp_enabled_at = now(), totp_last_step = $2, totp_recovery = $3 WHERE id = $1`,
      [userId, step, JSON.stringify(recoveryCodes.map(sha256))],
    );
    return { recoveryCodes };
  }

  async disable(userId: string, password: string, code: string): Promise<void> {
    const row = await this.row(userId);
    await this.assertPassword(row.passwordHash, password);
    if (!row.enabledAt) return;
    if (!(await this.consume(userId, code))) throw new BadRequestException('El código no es correcto');
    await this.dataSource.query(
      `UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, totp_recovery = '[]'
        WHERE id = $1`,
      [userId],
    );
  }

  async isEnabled(userId: string): Promise<boolean> {
    return !!(await this.row(userId)).enabledAt;
  }

  challenge(userId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId }, { secret: this.challengeSecret, expiresIn: '5m' });
  }

  /** Devuelve el usuario del reto si el código (o uno de respaldo) es válido. */
  async verify(challenge: string, code: string): Promise<string> {
    let userId: string;
    try {
      userId = (await this.jwt.verifyAsync<{ sub: string }>(challenge, { secret: this.challengeSecret })).sub;
    } catch {
      throw new UnauthorizedException('La verificación venció. Vuelve a iniciar sesión.');
    }
    if (!(await this.consume(userId, code))) throw new UnauthorizedException('El código no es correcto');
    return userId;
  }

  /** Cada código sirve una sola vez, incluso entre peticiones simultáneas. */
  private async consume(userId: string, input: string): Promise<boolean> {
    const row = await this.row(userId);
    if (!row.enabledAt || !row.secret) return false;
    const code = normalize(input);
    const step = matchStep(this.decrypt(row.secret), code);
    if (step !== null) {
      const [, used] = await this.dataSource.query(
        `UPDATE users SET totp_last_step = $2 WHERE id = $1 AND COALESCE(totp_last_step, 0) < $2`,
        [userId, step],
      );
      return used === 1;
    }
    const [, used] = await this.dataSource.query(
      `UPDATE users SET totp_recovery = totp_recovery - $2::text WHERE id = $1 AND totp_recovery ? $2::text`,
      [userId, sha256(code)],
    );
    return used === 1;
  }

  private async assertPassword(hash: string, password: string) {
    if (!(await argon2.verify(hash, password))) throw new BadRequestException('La contraseña no es correcta');
  }

  private async row(userId: string) {
    const [row] = await this.dataSource.query(
      `SELECT email, password_hash AS "passwordHash", totp_secret AS secret, totp_enabled_at AS "enabledAt",
              totp_recovery AS recovery
         FROM users WHERE id = $1`,
      [userId],
    );
    if (!row) throw new UnauthorizedException();
    return row as {
      email: string;
      passwordHash: string;
      secret: string | null;
      enabledAt: Date | null;
      recovery: string[];
    };
  }

  private encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private decrypt(value: string): string {
    const raw = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}
