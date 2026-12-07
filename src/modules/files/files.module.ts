import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditModule } from '../audit/audit.module';
import { FileUrlSigner } from './file-url-signer';
import { FilesController } from './files.controller';
import { FilesRepository } from './files.repository';
import { FilesService } from './files.service';
import { FileStorage } from './storage/file-storage';
import { LocalFileStorage } from './storage/local-file-storage';

@Module({
  imports: [AuditModule],
  controllers: [FilesController],
  providers: [
    FilesRepository,
    FilesService,
    FileUrlSigner,
    {
      provide: FileStorage,
      inject: [ConfigService],
      useFactory: (config: ConfigService): FileStorage => {
        const driver = config.get<string>('FILES_DRIVER') ?? 'local';
        if (driver === 'local') return new LocalFileStorage(config.get<string>('FILES_LOCAL_DIR') ?? 'storage');
        // Punto de extensión: aquí se conecta el driver S3 cuando exista el bucket.
        throw new Error(`FILES_DRIVER=${driver} aún no está implementado`);
      },
    },
  ],
  exports: [FilesService],
})
export class FilesModule {}
