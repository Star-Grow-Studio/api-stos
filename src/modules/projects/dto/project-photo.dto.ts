import { IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

/** Datos descriptivos al subir fotos (se aplican a todas las del envío). */
export class UploadProjectPhotoDto {
  /** Área o subárea del mismo proyecto; sin ella la foto es del proyecto en general. */
  @ValidateIf((_, value) => value !== undefined && value !== '') @IsUUID() areaId?: string;
  @IsOptional() @IsString() @MaxLength(300) caption?: string;
}

/** `null` o vacío quita el dato. */
export class UpdateProjectPhotoDto {
  @ValidateIf((_, value) => value !== undefined && value !== null && value !== '') @IsUUID() areaId?: string | null;
  @IsOptional() @IsString() @MaxLength(300) caption?: string | null;
}
