import { Module } from '@nestjs/common';
import { EXTERNAL_HTTP_CLIENT } from '../../contracts/http/external-http-client.interface';
import { FetchHttpClientService } from './fetch-http-client.service';
import { WebhookDispatcherService } from './webhook-dispatcher.service';

@Module({
  providers: [
    FetchHttpClientService,
    WebhookDispatcherService,
    { provide: EXTERNAL_HTTP_CLIENT, useExisting: FetchHttpClientService },
  ],
  exports: [
    EXTERNAL_HTTP_CLIENT,
    FetchHttpClientService,
    WebhookDispatcherService,
  ],
})
export class HttpInfrastructureModule {}
