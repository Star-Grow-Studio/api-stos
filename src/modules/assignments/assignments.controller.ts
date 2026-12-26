import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Sse,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable, interval, map, merge, startWith } from 'rxjs';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import type { UploadedFileLike } from '../files/files.types';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentFeedbackService } from './assignment-feedback.service';
import { AssignmentManagementService } from './assignment-management.service';
import { AssignmentsService, EVIDENCE_MAX_BYTES } from './assignments.service';
import {
  CancelDto,
  CompleteDto,
  CreateAssignmentDto,
  EvidenceDto,
  FeedbackDto,
  NonComplianceDto,
  ReopenDto,
  PushSubscriptionDto,
  ReplyDto,
  TaskDto,
  ToggleTaskDto,
  UpdateAssignmentDto,
  LocationDto,
} from './dto';
import { Operation, type FieldOperation } from './field-operation';
import { NonComplianceService } from './non-compliance.service';
import { OfflinePackService } from './offline-pack.service';
import { PushService } from './push.service';

@Controller('assignments')
export class AssignmentsController {
  constructor(
    private readonly assignments: AssignmentsService,
    private readonly events: AssignmentEvents,
    private readonly feedback: AssignmentFeedbackService,
    private readonly nonCompliance: NonComplianceService,
    private readonly management: AssignmentManagementService,
    private readonly offlinePack: OfflinePackService,
  ) {}

  @Get()
  @RequirePermissions('assignments:read')
  list(@CurrentUser() user: AuthUser) {
    return this.assignments.list(user);
  }

  /** Avisos en vivo: qué asignación cambió; el cliente vuelve a pedirla. */
  @Sse('stream')
  @RequirePermissions('assignments:read')
  async stream(@CurrentUser() user: AuthUser): Promise<Observable<MessageEvent>> {
    const changes = this.events
      .watch(tenantOf(user), await this.assignments.memberFilter(user))
      .pipe(map(({ assignmentId, type }): MessageEvent => ({ data: { assignmentId, type } })));
    const heartbeat = interval(25_000).pipe(
      startWith(0),
      map((): MessageEvent => ({ data: { type: 'ping' } })),
    );
    return merge(changes, heartbeat);
  }

  @Get('assignees')
  @RequirePermissions('assignments:create')
  assignees(@CurrentUser() user: AuthUser) {
    return this.assignments.assignees(tenantOf(user));
  }

  /** Comentarios rápidos de cierre; debe declararse antes que `GET :id`. */
  @Get('quick-comments')
  @RequirePermissions('assignments:read')
  quickComments(@CurrentUser() user: AuthUser) {
    return this.assignments.quickComments(tenantOf(user));
  }

  /** Trabajo pendiente del colaborador, para consultarlo sin conexión. */
  @Get('offline-pack')
  @RequirePermissions('assignments:read')
  pack(@CurrentUser() user: AuthUser) {
    return this.offlinePack.build(user);
  }

  /** Lo que necesita el formulario para crear asignaciones sin conexión. */
  @Get('offline-pack/planning')
  @RequirePermissions('assignments:create')
  planningPack(@CurrentUser() user: AuthUser) {
    return this.offlinePack.planning(user);
  }

  @Get(':id')
  @RequirePermissions('assignments:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.assignments.get(user, id);
  }

  @Post()
  @RequirePermissions('assignments:create')
  create(
    @Body() dto: CreateAssignmentDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.assignments.create(user, dto, ip, operation);
  }

  @Put(':id')
  @RequirePermissions('assignments:create')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAssignmentDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.management.update(user, id, dto, ip);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('assignments:create')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.management.cancel(user, id, dto.reason, ip);
  }

  @Post(':id/tasks')
  @RequirePermissions('assignments:create')
  addTask(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TaskDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.management.addTask(user, id, dto.title, ip);
  }

  @Delete(':id/tasks/:taskId')
  @RequirePermissions('assignments:create')
  removeTask(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.management.removeTask(user, id, taskId, ip);
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermissions('assignments:update')
  start(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() location: LocationDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.assignments.start(user, id, ip, location, operation);
  }

  @Patch(':id/tasks/:taskId')
  @RequirePermissions('assignments:update')
  toggleTask(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: ToggleTaskDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.assignments.toggleTask(user, id, taskId, dto.completed, ip, operation);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermissions('assignments:update')
  complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.assignments.complete(user, id, ip, dto, operation);
  }

  @Get(':id/history')
  @RequirePermissions('assignments:read')
  history(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.nonCompliance.history(user, id);
  }

  @Post(':id/non-compliances')
  @RequirePermissions('assignments:create')
  registerNonCompliance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: NonComplianceDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.nonCompliance.register(user, id, dto, ip);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermissions('assignments:create')
  reopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReopenDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.nonCompliance.reopen(user, id, dto, ip);
  }

  /** Salir de la espera por incumplimiento y volver al ciclo activo. */
  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions('assignments:create')
  resume(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.nonCompliance.resume(user, id, ip);
  }

  @Get(':id/feedback')
  @RequirePermissions('assignments:read')
  listFeedback(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.feedback.list(user, id);
  }

  @Post(':id/feedback')
  @RequirePermissions('assignments:read')
  post(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FeedbackDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.feedback.add(user, id, { comment: dto.comment, category: dto.category }, ip, operation);
  }

  @Post(':id/feedback/:feedbackId/replies')
  @RequirePermissions('assignments:read')
  reply(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('feedbackId', ParseUUIDPipe) parentId: string,
    @Body() dto: ReplyDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.feedback.add(user, id, { comment: dto.comment, parentId }, ip, operation);
  }

  @Get(':id/request-photos')
  @RequirePermissions('assignments:read')
  requestPhotos(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.assignments.requestPhotos(user, id);
  }

  @Get(':id/evidences')
  @RequirePermissions('assignments:read')
  evidences(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.assignments.evidences(user, id);
  }

  @Post(':id/evidences')
  @RequirePermissions('assignments:update')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: EVIDENCE_MAX_BYTES, files: 1 } }))
  addEvidence(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body() dto: EvidenceDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
    @Operation() operation: FieldOperation,
  ) {
    return this.assignments.addEvidence(user, id, file, dto, ip, operation);
  }
}

/** Suscripción del navegador del usuario a sus notificaciones. */
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('public-key')
  @AuthOnly()
  publicKey() {
    return { publicKey: this.push.publicKey };
  }

  @Post('subscriptions')
  @HttpCode(204)
  @AuthOnly()
  async subscribe(@Body() dto: PushSubscriptionDto, @CurrentUser() user: AuthUser) {
    if (!(await this.push.subscribe(user.userId, dto))) {
      throw new BadRequestException('Servicio de notificaciones no admitido');
    }
  }

  @Delete('subscriptions')
  @HttpCode(204)
  @AuthOnly()
  async unsubscribe(@Body() dto: PushSubscriptionDto, @CurrentUser() user: AuthUser) {
    await this.push.unsubscribe(user.userId, dto.endpoint);
  }
}
