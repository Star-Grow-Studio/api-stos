import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import webpush from 'web-push';
import { mergePreferences, type NotificationCategory } from '../access-control/preferences';
import { MailService } from '../mail/mail.service';
import type { PushSubscriptionDto } from './dto';

/** Servicios push de los navegadores: no se envían peticiones a ningún otro host. */
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.apple\.com|mozilla\.com|windows\.com)$/;

export interface PushMessage {
  /** Decide, según las preferencias de cada quien, por qué canales sale. */
  category: NotificationCategory;
  title: string;
  body: string;
  /** Ruta de la app que abre la notificación. */
  url: string;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  readonly publicKey: string;

  constructor(
    private readonly dataSource: DataSource,
    private readonly mail: MailService,
    config: ConfigService,
  ) {
    const publicKey = config.get<string>('VAPID_PUBLIC_KEY');
    const privateKey = config.get<string>('VAPID_PRIVATE_KEY');
    this.publicKey = publicKey && privateKey ? publicKey : '';
    if (this.publicKey) {
      webpush.setVapidDetails(
        config.get<string>('VAPID_SUBJECT') ?? 'mailto:soporte@example.com',
        this.publicKey,
        privateKey!,
      );
    } else {
      this.logger.warn('Sin claves VAPID: las notificaciones push están desactivadas');
    }
  }

  async subscribe(userId: string, dto: PushSubscriptionDto): Promise<boolean> {
    if (!PUSH_HOSTS.test(new URL(dto.endpoint).hostname)) return false;
    // Un navegador compartido pasa a notificar al último usuario que lo activó.
    await this.dataSource.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = $2, p256dh = $3, auth = $4`,
      [dto.endpoint, userId, dto.keys.p256dh, dto.keys.auth],
    );
    return true;
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.dataSource.query(`DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`, [
      endpoint,
      userId,
    ]);
  }

  /**
   * Nunca falla: una notificación no entregada no debe deshacer la operación.
   * La bandeja in-app siempre registra; email y push salen según preferencias.
   */
  async send(userId: string, tenantId: string, message: PushMessage): Promise<void> {
    try {
      const [user] = await this.dataSource.query(
        `SELECT email, preferences FROM users WHERE id = $1 AND status = 'active'`,
        [userId],
      );
      if (!user) return;
      const { category, ...content } = message;
      await this.dataSource.query(
        `INSERT INTO notifications (tenant_id, user_id, category, title, body, url) VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, userId, category, content.title, content.body, content.url],
      );
      const channels = mergePreferences(user.preferences).notifications[category];
      if (channels.email) await this.mail.sendNotice(user.email, content.title, content.body, content.url);
      if (!channels.push || !this.publicKey) return;
      const rows: { endpoint: string; p256dh: string; auth: string }[] = await this.dataSource.query(
        `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1`,
        [userId],
      );
      await Promise.all(
        rows.map(async (row) => {
          try {
            await webpush.sendNotification(
              { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
              JSON.stringify(content),
              { TTL: 3600, timeout: 5000 },
            );
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) await this.unsubscribe(userId, row.endpoint);
            else this.logger.warn(`Push no entregado (${status ?? (error as Error).message})`);
          }
        }),
      );
    } catch (error) {
      this.logger.warn(`No se pudo notificar: ${(error as Error).message}`);
    }
  }
}
