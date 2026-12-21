import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../common/pagination.dto';
import { HEX_COLOR_REGEX, SLUG_REGEX, TENANT_SECTORS } from './constants';

export class InitialAdminDto {
  @IsEmail() @MaxLength(320) email!: string;
}

export class BrandColorsDto {
  @IsOptional() @Matches(HEX_COLOR_REGEX) primary?: string;
  @IsOptional() @Matches(HEX_COLOR_REGEX) secondary?: string;
  @IsOptional() @Matches(HEX_COLOR_REGEX) accent?: string;
  @IsOptional() @Matches(HEX_COLOR_REGEX) success?: string;
  @IsOptional() @Matches(HEX_COLOR_REGEX) warning?: string;
  @IsOptional() @Matches(HEX_COLOR_REGEX) danger?: string;
}

export class TenantBrandingDto {
  @IsOptional() @IsString() @MaxLength(2000) logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(2000) faviconUrl?: string;
  @IsOptional() @ValidateNested() @Type(() => BrandColorsDto) colors?: BrandColorsDto;
  @IsOptional() @IsString() @MaxLength(20) borderRadius?: string;
  @IsOptional() @IsIn(['light', 'dark', 'system']) themeMode?: 'light' | 'dark' | 'system';
}

export class TenantSettingsDto {
  @IsOptional() @IsString() @MaxLength(20) locale?: string;
  @IsOptional() @IsString() @MaxLength(80) timezone?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(3) currency?: string;
  @IsOptional() @IsString() @MaxLength(30) dateFormat?: string;
}

export class TenantDomainDto {
  @IsOptional()
  @IsString()
  @Matches(SLUG_REGEX, { message: 'subdominio inválido (3-63 caracteres: a-z, 0-9 y guiones)' })
  subdomain?: string;

  @IsOptional() @IsString() @MaxLength(255) customDomain?: string;
}

export class TenantLimitsDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) users?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) projects?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) storageGb?: number;
}

export class CreateTenantDto {
  @IsString() @MinLength(2) @MaxLength(200) name!: string;
  @IsString() @Matches(SLUG_REGEX, { message: 'slug inválido (3-63 caracteres: a-z, 0-9 y guiones)' })
  slug!: string;

  @IsOptional() @IsUUID() planId?: string;
  @IsOptional() @IsString() @MaxLength(50) planCode?: string;

  @IsOptional() @ValidateNested() @Type(() => InitialAdminDto) admin?: InitialAdminDto;
  @IsOptional() @IsEmail() @MaxLength(320) contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(240) legalName?: string;
  @IsOptional() @IsIn(TENANT_SECTORS) sector?: (typeof TENANT_SECTORS)[number];

  @IsOptional() @ValidateNested() @Type(() => TenantDomainDto) domain?: TenantDomainDto;
  @IsOptional() @ValidateNested() @Type(() => TenantBrandingDto) branding?: TenantBrandingDto;
  @IsOptional() @ValidateNested() @Type(() => TenantSettingsDto) settings?: TenantSettingsDto;
  @IsOptional() @ValidateNested() @Type(() => TenantLimitsDto) limits?: TenantLimitsDto;
  @IsOptional() @IsObject() features?: Record<string, boolean>;
}

export class UpdateTenantDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(200) name?: string;
  @IsOptional()
  @IsString()
  @Matches(SLUG_REGEX, { message: 'slug inválido (3-63 caracteres: a-z, 0-9 y guiones)' })
  slug?: string;

  @IsOptional() @IsUUID() planId?: string;
  @IsOptional() @IsString() @MaxLength(50) planCode?: string;

  @IsOptional() @IsEmail() @MaxLength(320) contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(240) legalName?: string;
  @IsOptional() @IsIn(TENANT_SECTORS) sector?: (typeof TENANT_SECTORS)[number];

  @IsOptional() @ValidateNested() @Type(() => TenantDomainDto) domain?: TenantDomainDto;
  @IsOptional() @ValidateNested() @Type(() => TenantBrandingDto) branding?: TenantBrandingDto;
  @IsOptional() @ValidateNested() @Type(() => TenantSettingsDto) settings?: TenantSettingsDto;
  @IsOptional() @ValidateNested() @Type(() => TenantLimitsDto) limits?: TenantLimitsDto;
  @IsOptional() @IsObject() features?: Record<string, boolean>;
}

export class ChangePlanDto {
  @IsUUID() planId!: string;
}

export class StatusReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class ListTenantsDto extends PaginationDto {
  @IsOptional() @IsIn(['active', 'suspended', 'cancelled']) status?: 'active' | 'suspended' | 'cancelled';
  @IsOptional() @IsUUID() planId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class AvailabilityQueryDto {
  @IsString() @MinLength(1) @MaxLength(100) subdomain!: string;
}

/** Recorta, descarta vacíos y quita duplicados de la lista de comentarios rápidos. */
const trimComments = ({ value }: { value: unknown }): unknown =>
  Array.isArray(value)
    ? [
        ...new Set(
          value
            .map((item) => (typeof item === 'string' ? item.trim() : item))
            .filter((item): item is string => typeof item === 'string' && item.length > 0),
        ),
      ]
    : value;

/** Comentarios rápidos de cierre que el superadmin configura por empresa. */
export class QuickCommentsDto {
  @Transform(trimComments)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(140, { each: true })
  comments!: string[];
}
