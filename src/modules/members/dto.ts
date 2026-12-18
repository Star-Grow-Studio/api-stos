import { ArrayMaxSize, ArrayUnique, IsArray, IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PaginationDto } from '../../common/pagination.dto';

const ROLE_CODE = /^[a-z][a-z0-9_]{1,49}$/;

export class InviteUserDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @Matches(ROLE_CODE) roleCode!: string;
}

export class ChangeRoleDto {
  @IsString() @Matches(ROLE_CODE) roleCode!: string;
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
