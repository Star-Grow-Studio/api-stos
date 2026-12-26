import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsEmail, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

import { HEX_COLOR_REGEX } from '../tenants/constants';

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
  @IsBoolean() autoApproveEvidence!: boolean;
}

export class ReportOptionsDto {
  @Transform(trim) @IsString() @MaxLength(120) header!: string;
  @Transform(trim) @IsString() @MaxLength(300) footer!: string;
  @IsBoolean() showLogo!: boolean;
  @IsArray() @ArrayMaxSize(4) @IsString({ each: true }) @MaxLength(60, { each: true }) signatures!: string[];
  @IsInt() @Min(0) @Max(6) photosPerAssignment!: number;
  @IsBoolean() onlyApprovedEvidence!: boolean;
  /** Secciones elegidas por tipo de informe. */
  @IsObject() sections!: Record<string, string[]>;
  @IsObject() schedules!: Record<string, unknown>;
}

export class RolePermissionsDto {
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) permissions!: string[];
}

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** Apariencia de la empresa: color principal y tema por defecto. */
export class AppearanceDto {
  /** `null` vuelve al color de la plataforma. */
  @ValidateIf((_, v) => v !== null) @Matches(HEX_COLOR_REGEX, { message: 'El color debe tener el formato #RRGGBB' })
  primaryColor!: string | null;
  @IsIn(THEME_MODES) themeMode!: ThemeMode;
}
