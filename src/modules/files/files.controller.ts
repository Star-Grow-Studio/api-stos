import { Controller, Get, Param, ParseUUIDPipe, Query, Res, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common/auth/decorators';
import { FileUrlSigner } from './file-url-signer';
import { FilesService } from './files.service';

/** Entrega de archivos mediante URL firmada (ver `FileUrlSigner`). */
@Controller('files')
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly signer: FileUrlSigner,
  ) {}

  @Public()
  @Get(':id/content')
  async content(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Res() res: Response,
  ) {
    // Mismo error para firma inválida y archivo inexistente: no se revela cuál ocurrió.
    if (!this.signer.verify(id, Number(exp), String(sig ?? ''))) throw new NotFoundException('Archivo no encontrado');
    const file = await this.files.open(id);
    res
      .setHeader('Content-Type', file.mimeType)
      .setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .setHeader('X-Content-Type-Options', 'nosniff')
      .setHeader('Cache-Control', 'private, max-age=300')
      // La SPA (otro origen) las muestra con <img>; helmet las restringe a same-origin por defecto.
      .setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(file.data);
  }
}
