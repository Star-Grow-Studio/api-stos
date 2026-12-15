import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Imagen incrustada: el cliente la reduce antes de enviarla. */
export const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|svg\+xml)[;,]/;
/** El cuerpo de una petición JSON admite 100 KB. */
export const IMAGE_MAX_LENGTH = 90_000;

export class UpdateOrganizationDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) name!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) taxId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) registryNumber?: string;
  @Transform(trim) @ValidateIf((_, v) => !!v) @IsEmail() @MaxLength(320) contactEmail?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(240) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) city?: string;
  /** Vacío quita el logotipo; ausente lo conserva. */
  @ValidateIf((_, v) => !!v) @IsString() @Matches(IMAGE_DATA_URL) @MaxLength(IMAGE_MAX_LENGTH) logoUrl?: string;
}

export class OperationRulesDto {
  @IsInt() @Min(0) @Max(10) minEvidences!: number;
  @IsInt() @Min(1) @Max(10) maxEvidences!: number;
  @IsInt() @Min(10) @Max(2000) maxGpsErrorM!: number;
  @IsBoolean() requireLocationToStart!: boolean;
  @IsBoolean() requireLocationToComplete!: boolean;
  @IsBoolean() autoResolveRequest!: boolean;
}
