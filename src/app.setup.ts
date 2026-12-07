import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';

/** Configuración HTTP común a la app real y a los tests e2e (que deben ejecutar lo mismo). */
export function configureApp(app: INestApplication): void {
  app.use(helmet());
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableCors({ origin: ['http://localhost:4200'], credentials: true }); // Angular en dev
  (app as NestExpressApplication).set('trust proxy', 1);
}
