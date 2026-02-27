import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnimalService } from './animal.service';
import { AnimalController } from './animal.controller';
import { Animal } from '../../../../libs/data/src/entities/animal.entity'; 
import { Media } from '../../../../libs/data/src/entities/media.entity'; 
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../audit/audit.module';
import { AwsS3Module } from '@lib/aws-s3/aws-s3.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Animal, Media]),
    AuthModule, 
    AuditModule,
    AwsS3Module,
  ],
  controllers: [AnimalController],
  providers: [AnimalService],
  exports: [AnimalService]
})
export class AnimalModule {}