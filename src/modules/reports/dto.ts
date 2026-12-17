import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

import { REPORT_TYPES, type ReportType } from '../settings/report-options';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class GenerateReportDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsIn(REPORT_TYPES) type!: ReportType;
  /** Ausente = consolidado de todos los proyectos. */
  @IsOptional() @IsUUID() projectId?: string;
  @Matches(DATE) periodStart!: string;
  @Matches(DATE) periodEnd!: string;
  @IsIn(['PDF', 'EXCEL']) format!: 'PDF' | 'EXCEL';
}

export class DownloadReportDto {
  @IsIn(['PDF', 'EXCEL']) format!: 'PDF' | 'EXCEL';
}
