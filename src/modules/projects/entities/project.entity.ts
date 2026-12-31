import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { ProjectStatus } from '../constants/project.constants';

@Entity('projects')
export class ProjectEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) tenantId!: string;
  @Column({ type: 'varchar', length: 50 }) code!: string;
  @Column({ type: 'varchar', length: 200 }) name!: string;
  @Column({ type: 'varchar', length: 200 }) client!: string;
  @Column({ type: 'varchar', length: 200 }) owner!: string;
  @Column({ type: 'varchar', length: 254, nullable: true }) ownerEmail!: string | null;
  @Column({ type: 'varchar', length: 20 }) status!: ProjectStatus;
  /** `null` = se calcula con el trabajo hecho. */
  @Column({ type: 'int', nullable: true }) progress!: number | null;
  @Column({ type: 'date' }) startDate!: string;
  @Column({ type: 'date' }) endDate!: string;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) archivedAt!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt!: Date;
}
