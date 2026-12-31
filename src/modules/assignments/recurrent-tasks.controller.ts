import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { RecurrentTaskDto, RecurrentTaskStatusDto } from './dto';
import { RecurrentTasksService } from './recurrent-tasks.service';

/** Solo para quien puede crear asignaciones. */
@Controller('recurrent-tasks')
export class RecurrentTasksController {
  constructor(private readonly tasks: RecurrentTasksService) {}

  @Get()
  @RequirePermissions('assignments:plan')
  list(@CurrentUser() user: AuthUser) {
    return this.tasks.list(user);
  }

  @Post()
  @RequirePermissions('assignments:plan')
  create(@Body() dto: RecurrentTaskDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.tasks.create(user, dto, ip);
  }

  @Put(':id')
  @RequirePermissions('assignments:plan')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecurrentTaskDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tasks.update(user, id, dto, ip);
  }

  @Patch(':id')
  @RequirePermissions('assignments:plan')
  setActive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecurrentTaskStatusDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tasks.setActive(user, id, dto.isActive, ip);
  }

  @Post(':id/duplicate')
  @RequirePermissions('assignments:plan')
  duplicate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.tasks.duplicate(user, id, ip);
  }

  @Post(':id/generate')
  @HttpCode(200)
  @RequirePermissions('assignments:plan')
  generate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.generateNow(user, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('assignments:plan')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.tasks.remove(user, id, ip);
  }
}
