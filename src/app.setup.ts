import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';

import { clientContext } from './common/client-context';

/** Configuración HTTP común a la app real y a los tests e2e (que deben ejecutar lo mismo). */
export function configureApp(app: INestApplication): void {
  app.use(helmet());
  app.use((req: { headers: Record<string, string | undefined>; ip?: string }, _res: unknown, next: () => void) =>
    clientContext.run({ userAgent: req.headers['user-agent'] ?? null, ip: req.ip ?? null }, next),
  );
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableCors({
    origin: [
      'http://localhost:4200', // Angular en dev
      'http://localhost:4201',
      'https://star-grow-os.vercel.app', // frontend desplegado en Vercel
    ],
    credentials: true,
  });
  (app as NestExpressApplication).set('trust proxy', 1);
}
