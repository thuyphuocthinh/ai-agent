import { Module } from '@nestjs/common';
import { ArtifactTmpManagerService } from './artifact-tmp-manager.service';
import { ARTIFACT_TMP_MANAGER } from '../../contracts/storage/artifact-tmp.interface';
import { STORAGE_SERVICE } from '../../contracts/storage/storage.interface';
import { TABULAR_PROFILER } from '../../contracts/storage/tabular-profiler.interface';
import { HttpInfrastructureModule } from '../http/http-infrastructure.module';
import { S3StorageService } from './s3-storage.service';
import { LocalStorageService } from './local-storage.service';
import { DiskStorageService } from './disk-storage.service';
import { RustTabularProfilerAdapter } from './rust-tabular-profiler.adapter';

@Module({
  imports: [HttpInfrastructureModule],
  providers: [
    ArtifactTmpManagerService,
    S3StorageService,
    LocalStorageService,
    DiskStorageService,
    RustTabularProfilerAdapter,
    {
      provide: ARTIFACT_TMP_MANAGER,
      useExisting: ArtifactTmpManagerService,
    },
    {
      provide: TABULAR_PROFILER,
      useExisting: RustTabularProfilerAdapter,
    },
    {
      provide: STORAGE_SERVICE,
      useFactory: (
        s3: S3StorageService,
        disk: DiskStorageService,
        local: LocalStorageService,
      ) => {
        const driver = process.env.STORAGE_DRIVER?.toLowerCase();
        if (driver === 'memory') return local;
        if (driver === 's3' || process.env.S3_BUCKET) return s3;
        return disk;
      },
      inject: [S3StorageService, DiskStorageService, LocalStorageService],
    },
  ],
  exports: [
    ArtifactTmpManagerService,
    ARTIFACT_TMP_MANAGER,
    TABULAR_PROFILER,
    STORAGE_SERVICE,
    LocalStorageService,
    DiskStorageService,
  ],
})
export class StorageModule {}
