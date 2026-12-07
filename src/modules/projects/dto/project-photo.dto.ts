import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Datos descriptivos al subir fotos (se aplican a todas las del envío). */
export class UploadProjectPhotoDto {
  @IsOptional() @IsString() @MaxLength(100) area?: string;
  @IsOptional() @IsString() @MaxLength(300) caption?: string;
}

/** `null` o vacío quita el dato. */
export class UpdateProjectPhotoDto {
  @IsOptional() @IsString() @MaxLength(100) area?: string | null;
  @IsOptional() @IsString() @MaxLength(300) caption?: string | null;
}
