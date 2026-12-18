import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { CreateProjectDto, normalizeEmail } from './create-project.dto';

/** Todos los campos son opcionales; `description: null` y `ownerEmail: null` los vacían. */
export class UpdateProjectDto extends PartialType(OmitType(CreateProjectDto, ['description', 'ownerEmail'] as const)) {
  @IsOptional() @IsString() @MaxLength(5000) description?: string | null;
  @IsOptional() @Transform(normalizeEmail) @IsEmail() @MaxLength(254) ownerEmail?: string | null;
}
