import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateAreaDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(160) name!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000) description?: string | null;
  /** Presente = se crea una subárea de ese área. */
  @IsOptional() @IsUUID() parentId?: string | null;
}

/** El área no cambia de padre: solo nombre y descripción (`null` o vacío la quita). */
export class UpdateAreaDto {
  @ValidateIf((_, value) => value !== undefined) @Transform(trim) @IsString() @MinLength(1) @MaxLength(160) name?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000) description?: string | null;
}
