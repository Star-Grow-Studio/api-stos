import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity('tenants')
export class TenantEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar', length: 200 }) name!: string;
  @Column({ type: 'varchar', length: 100, unique: true }) slug!: string;
  @Column({ type: 'varchar', length: 240, nullable: true }) legalName!: string | null;
  @Column({ type: 'citext', nullable: true }) contactEmail!: string | null;
  @Column({ type: 'varchar', length: 40, default: 'servicios' }) sector!: string;
  @Column({ type: 'varchar', length: 100, nullable: true }) subdomain!: string | null;
  @Column({ type: 'varchar', length: 255, nullable: true }) customDomain!: string | null;
  @Column({ type: 'jsonb', default: () => `'{}'` }) limitsOverride!: Record<string, unknown>;
  @Column({ type: 'jsonb', default: () => `'{}'` }) featureOverrides!: Record<string, unknown>;
  @Column({ type: 'enum', enumName: 'tenant_status', enum: ['active', 'suspended', 'cancelled'] })
  status!: 'active' | 'suspended' | 'cancelled';
  @Column({ type: 'uuid' }) planId!: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt!: Date;
}
