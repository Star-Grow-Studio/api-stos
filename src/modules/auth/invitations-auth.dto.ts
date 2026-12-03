import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export class InvitationTokenDto {
  @IsString() @Matches(TOKEN) token!: string;
}

export class AcceptInvitationDto {
  @IsString() @Matches(TOKEN) token!: string;
  @IsString() @MinLength(10) @MaxLength(128) password!: string;
  @IsString() @MinLength(1) @MaxLength(120) firstName!: string;
  @IsString() @MinLength(1) @MaxLength(120) lastName!: string;
}