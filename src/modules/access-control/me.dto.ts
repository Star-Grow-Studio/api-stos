import { Transform } from 'class-transformer';
import { IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

import { IMAGE_DATA_URL, IMAGE_MAX_LENGTH } from '../settings/dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PreferencesDto {
  @IsString() locale!: string;
  @IsString() @MaxLength(60) timezone!: string;
  @IsString() dateFormat!: string;
  @IsObject() notifications!: Record<string, unknown>;
}

export class UpdateProfileDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) firstName!: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) lastName!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) jobTitle?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) specialty?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(160) location?: string;
  /** Vacío quita la foto; ausente la conserva. */
  @ValidateIf((_, v) => !!v) @IsString() @Matches(IMAGE_DATA_URL) @MaxLength(IMAGE_MAX_LENGTH) avatarUrl?: string;
}
