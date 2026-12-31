import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUUID,
  MaxLength, MinLength,
} from 'class-validator';
import { PaginationDto } from '../../common/pagination.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class InviteUserDto {
  @IsEmail() @MaxLength(320) email!: string;
  /** Sin grupos entra al que la empresa marcó para las invitaciones de proyecto. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ArrayUnique() @IsUUID('all', { each: true }) groupIds?: string[];
}

export class SetMemberGroupsDto {
  @IsArray() @ArrayMaxSize(50) @ArrayUnique() @IsUUID('all', { each: true }) groupIds!: string[];
}

export class CreateGroupDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(240) description?: string;
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) permissions!: string[];
  /** Grupos a los que sus miembros pueden invitar o agregar personas. */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) assignableGroupIds?: string[];
  /** Recibe a quienes se invitan desde un proyecto. Solo hay uno por empresa. */
  @IsOptional() @IsBoolean() isDefault?: boolean;
  /** Sus permisos valen en todos los proyectos; si no, en los de `projectIds` y en los asignados a cada persona. */
  @IsOptional() @IsBoolean() allProjects?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) projectIds?: string[];
}

export class UpdateGroupDto extends PartialType(CreateGroupDto) {}

export class ChangeGroupMembersDto {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) add?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) remove?: string[];
}

export class ListMembersDto extends PaginationDto {
  @IsOptional() @IsIn(['active', 'inactive']) status?: 'active' | 'inactive';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class UpdateCollaboratorDto {
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(100) jobTitle?: string;
  @IsOptional() @IsString() @MaxLength(100) specialty?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ArrayUnique() @IsUUID('all', { each: true }) projectIds?: string[];
}
