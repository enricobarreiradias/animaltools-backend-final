import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import pgConfig from './pg';

// --- Importações das Entidades ---
import { User } from '../../data/src/entities/user.entity';
import { Animal } from '../../data/src/entities/animal.entity';
import { DentalEvaluation } from '../../data/src/entities/dental-evaluation.entity';
import { Media } from '../../data/src/entities/media.entity';
import { ToothEvaluation } from '../../data/src/entities/tooth-evaluation.entity';
import { AuditLog } from '../../data/src/entities/audit-log.entity';

// LISTA DE ENTIDADES COMPLETA
const animaltoolsEntities = [
  User,
  Animal,
  DentalEvaluation,
  Media,
  ToothEvaluation, 
  AuditLog, 
];

const animaltoolsDbConfig = pgConfig('animaltools');

console.log('🕵️ SENHA QUE O NEST ESTÁ USANDO:', process.env.DB_PASSWORD || animaltoolsDbConfig.password);

export const animaltoolsTypeOrmConfig: TypeOrmModuleOptions = {
  type: 'postgres',
  host: process.env.DB_HOSTNAME || animaltoolsDbConfig.host,
  port: Number(process.env.DB_PORT) || animaltoolsDbConfig.port,
  username: process.env.DB_USERNAME || animaltoolsDbConfig.user,
  password: process.env.DB_PASSWORD || animaltoolsDbConfig.password,
  database: process.env.DB_NAME || animaltoolsDbConfig.database,

  entities: [...animaltoolsEntities],
  synchronize: false, // Use com cuidado em produção
  logging: process.env.ENABLE_DEV_ENV === '1' ? ['query', 'error'] : false,
};
