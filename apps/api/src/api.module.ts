import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config'; // Importe o ConfigService
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { APP_INTERCEPTOR } from '@nestjs/core'; 
import { AuditInterceptor } from './audit/audit.interceptor'; 

import { DentalEvaluationModule } from './dental-evaluation/dental-evaluation.module';
import { UserModule } from './user/user.module';

import { AnimalModule } from './animal/animal.module';
import { EvaluationModule } from './evaluation/evaluation.module';
import { AuthModule } from './auth/auth.module';
import { AuditModule } from './audit/audit.module';

@Module({
  imports: [
    // 1. Configuração Global (Lendo o .env)
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env', 
    }),

    // 2. Banco de Dados Dinâmico
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST', 'localhost'),
        port: configService.get<number>('DB_PORT', 5432),
        username: configService.get<string>('DB_USERNAME', 'postgres'),
        password: configService.get<string>('DB_PASSWORD', '123456'), // Pega a senha do .env
        database: configService.get<string>('DB_DATABASE', 'animaltools_db'),
        entities: [__dirname + '/../../**/*.entity{.ts,.js}'],
        autoLoadEntities: true,
        synchronize: true, // Use false + migrations em produção real no futuro
      }),
    }),

    // 3. Arquivos Estáticos (Uploads)
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '../../..', 'uploads'),
      serveRoot: '/uploads',
    }),

    // 4. Módulos de Funcionalidade
    AuthModule,
    UserModule,
    AnimalModule,
    EvaluationModule,
    DentalEvaluationModule,
    AuditModule,
  ],
  controllers: [],
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class ApiModule {}