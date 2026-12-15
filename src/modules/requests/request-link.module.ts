import { Module } from '@nestjs/common';
import { RequestEvents } from './request-events.service';
import { RequestLink } from './request-link.service';

@Module({ providers: [RequestEvents, RequestLink], exports: [RequestEvents, RequestLink] })
export class RequestLinkModule {}
