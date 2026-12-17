import { IsEmail, IsIn, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class LoginDto {
  @IsEmail() email!: string;
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
}

export class RefreshDto {
  @IsString() @MinLength(20) refreshToken!: string;
}

export class TwoFactorSetupDto {
  @IsString() @MaxLength(200) password!: string;
}

export class TwoFactorCodeDto {
  @IsString() @MaxLength(20) code!: string;
}

export class TwoFactorDisableDto {
  @IsString() @MaxLength(200) password!: string;
  @IsString() @MaxLength(20) code!: string;
}

export class TwoFactorLoginDto {
  @IsString() @MaxLength(1000) challenge!: string;
  @IsString() @MaxLength(20) code!: string;
}

export class SelectContextDto {
  @IsIn(['platform', 'tenant']) type!: 'platform' | 'tenant';
  @ValidateIf((o) => o.type === 'tenant') @IsUUID() tenantId?: string;
}