import { Injectable, HttpException, NotFoundException, Logger, HttpStatus } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, DeepPartial } from 'typeorm';
import axios from 'axios';
import * as config from 'config';
import { CreateAnimalDto } from './dto/create-animal.dto';
import { UpdateAnimalDto } from './dto/update-animal.dto';
import { Animal } from '@app/data/entities/animal.entity';
import { Media } from '../../../../libs/data/src/entities/media.entity';
import { PhotoType } from '../../../../libs/data/src/enums/dental-evaluation.enums'; 
import { AuditService } from '../audit/audit.service';
import { AwsS3Service } from '@lib/aws-s3/aws-s3.service'; 


interface FarmResult {
  farm: string;
}
interface ClientResult {
  client: string;
}
interface LotResult {
    lot: string;
}
interface PreparedPhoto {
        originalLink: string;
        finalUrl: string;
        latitude?: number;
        longitude?: number;
        photoType: PhotoType;
    }


@Injectable()
export class AnimalService {
  private readonly logger = new Logger(AnimalService.name);
  private readonly bucketName: string;

  constructor(
    @InjectRepository(Animal)
    private animalRepository: Repository<Animal>,

    @InjectRepository(Media) 
    private mediaRepository: Repository<Media>,

    private dataSource: DataSource,
    private auditService: AuditService,
    private readonly s3Service: AwsS3Service,
  ) {
    // Leitura segura da configuração AWS via 'config'
    const s3BucketConfig = config.has('aws.s3.buckets.animaltoolsImages') 
        ? config.get<any>('aws.s3.buckets.animaltoolsImages') 
        : { name: 'animaltools-media', region: 'us-east-1' };

    this.bucketName = s3BucketConfig.name;

  }

  

  async processWebhook(data: any) {
    // ============================================================
    // FASE 1: PRÉ-PROCESSAMENTO DE FOTOS (FORA DA TRANSACTION)
    // Upload S3 acontece aqui. Se falhar, nada foi salvo no banco.
    // Se o banco falhar depois, o arquivo no S3 fica órfão, mas
    // isso é aceitável pois S3 não é transacional por natureza.
    // ============================================================
    let photosArray: any[] = [];
    if (data.fotos) {
        photosArray = Array.isArray(data.fotos)
            ? data.fotos
            : Object.values(data.fotos);
    }

    const preparedPhotos: PreparedPhoto[] = [];

    // Usamos uma tag temporária para logs (o tagCode real vem do data)
    const tagCodeForLog = data['n_do_Animal'] || data['n°_do_Animal'] || 'UNKNOWN';

    for (const [index, foto] of photosArray.entries()) {
        const link = foto['link_do_driver'];
        let finalUrl = link;

        if (link?.includes('drive.google.com')) {
            try {
                this.logger.log(`[FASE 1] Migrando imagem ${index + 1} para S3 (Animal: ${tagCodeForLog})...`);
                const s3Url = await this.processDriveImageToS3(link, tagCodeForLog, index);

                if (s3Url) {
                    finalUrl = s3Url;
                    this.logger.log(`[FASE 1] Upload S3 concluído: ${finalUrl}`);
                } else {
                    this.logger.warn(`[FASE 1] Upload S3 falhou. Guardando link original.`);
                }
            } catch (e) {
                this.logger.error(`[FASE 1] Erro ao subir para S3: ${e.message}`, e.stack);
                // Não lança: continua com o link original como fallback
            }
        }

        preparedPhotos.push({
            originalLink: link,
            finalUrl,
            latitude: foto['latitude'] || foto['latitude_latitude'],
            longitude: foto['longitude'] || foto['latitude_longitude'],
            photoType: index === 0 ? PhotoType.FRONTAL : PhotoType.LATERAL_LEFT,
        });
    }

    // ============================================================
    // FASE 2: PERSISTÊNCIA (DENTRO DA TRANSACTION)
    // Tudo que toca o banco entra aqui. As URLs do S3 já estão prontas.
    // ============================================================
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
        const tagCode = data['n_do_Animal'] || data['n°_do_Animal'];
        const sisbov = data['n_do_SISBOV'] || data['n°_do_SISBOV'];

        let entryDate = new Date();
        const dateStr = data['data_de_entrada_criado'];
        const timeStr = data['horario_de_entrada_criado'] || data['horário_de_entrada_criado'] || '00:00:00';

        if (dateStr) {
            const parsedDate = new Date(`${dateStr}T${timeStr}`);
            if (!isNaN(parsedDate.getTime())) entryDate = parsedDate;
        }

        let animalAge: number | null = null;
        if (data['data_de_nascimento']) {
            animalAge = this.calculateAgeInMonths(data['data_de_nascimento']);
        }

        const mappedData: DeepPartial<Animal> = {
            tagCode,
            chip: data['chip'],
            sisbovNumber: sisbov,
            externalCategoryId: data['categoria_id'],
            category: data['nome_categoria_id'],
            externalBreedId: data['raca_id'],
            breed: data['nome_raca_id'],
            externalCoatId: data['pelagem_id'],
            coatColor: data['nome_pelagem_id'],
            currentWeight: data['peso_atual'] ? Number(data['peso_atual']) : 0,
            bodyScore: data['score_in'] != null ? Number(data['score_in']) : null,
            bodyScoreOut: data['score_out'] != null ? Number(data['score_out']) : null,
            externalCostCenterId: data['centro_de_custo_id'],
            farm: data['nome_centro_de_custo_id'],
            externalStockLocationId: data['local_de_estoque_id'],
            location: data['nome_local_de_estoque_id'],
            externalLotId: data['lote_id'],
            lot: data['nome_lote_id'],
            birthDate: data['data_de_nascimento'] ? new Date(data['data_de_nascimento']) : null,
            age: animalAge,
            status: data['status'] || 'Ativo',
            collectionDate: entryDate,
            entryDate,
            externalModificationDate: data['data_de_entrada_modificado']
                ? new Date(data['data_de_entrada_modificado'])
                : undefined,
        };

        let animal: Animal | null = null;
        let actionType = 'CREATED';

        if (mappedData.sisbovNumber) {
            animal = await queryRunner.manager.findOne(Animal, { where: { sisbovNumber: mappedData.sisbovNumber } });
        }
        if (!animal && mappedData.chip) {
            animal = await queryRunner.manager.findOne(Animal, { where: { chip: mappedData.chip } });
            if (animal) this.logger.warn(`Animal encontrado pelo CHIP (${mappedData.chip}).`);
        }
        if (!animal && mappedData.tagCode) {
            animal = await queryRunner.manager.findOne(Animal, { where: { tagCode: mappedData.tagCode } });
            if (animal) this.logger.warn(`Animal encontrado pelo TagCode (${mappedData.tagCode}).`);
        }

        if (animal) {
            Object.assign(animal, mappedData);
            actionType = 'UPDATED';
        } else {
            animal = queryRunner.manager.create(Animal, mappedData);
            actionType = 'CREATED';
        }

        const savedAnimal = await queryRunner.manager.save(animal);

        // --- PERSISTÊNCIA DAS FOTOS  ---
        for (const photo of preparedPhotos) {
            // Tenta encontrar pela URL original do Drive primeiro
            let existingMedia = await queryRunner.manager.findOne(Media, {
                where: { originalDriveUrl: photo.originalLink, animal: { id: savedAnimal.id } },
            });

            // Fallback: busca pelo s3UrlPath (registros antigos)
            if (!existingMedia) {
                existingMedia = await queryRunner.manager.findOne(Media, {
                    where: { s3UrlPath: photo.originalLink, animal: { id: savedAnimal.id } },
                });
            }

            const isDriveLink   = existingMedia?.s3UrlPath?.includes('drive.google.com');
            const isHtmlError   = existingMedia?.s3UrlPath?.includes('.html');
            const isMissingHttp = existingMedia?.s3UrlPath && !existingMedia.s3UrlPath.startsWith('http');
            const needsUpdate   = !existingMedia || isDriveLink || isHtmlError || isMissingHttp;

            if (needsUpdate) {
                if (!existingMedia) {
                    const newMedia = queryRunner.manager.create(Media, {
                        animal: savedAnimal,
                        s3UrlPath: photo.finalUrl,
                        originalDriveUrl: photo.originalLink,
                        latitude: photo.latitude,
                        longitude: photo.longitude,
                        photoType: photo.photoType,
                    });
                    await queryRunner.manager.save(newMedia);
                } else {
                    existingMedia.s3UrlPath = photo.finalUrl;
                    await queryRunner.manager.save(existingMedia);
                }
            }
        }

        await queryRunner.commitTransaction();
        return { action: actionType, id: savedAnimal.id, tag: savedAnimal.tagCode };

    } catch (err) {
        await queryRunner.rollbackTransaction();
        this.logger.error(`[FASE 2] Erro na transaction: ${err.message}`);
        throw new HttpException('Erro ao processar dados externos', HttpStatus.BAD_REQUEST);
    } finally {
        await queryRunner.release();
    }
}

  // --- SINCRONIZAÇÃO PULL ---
  async syncFromExternalApi(start?: string, end?: string) {
    const today = new Date();
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(today.getDate() - 7);

    const formatDate = (date: Date) => date.toISOString().split('T')[0];

    const dtInit = start || formatDate(sevenDaysAgo);
    const dtEnd = end || formatDate(today);
    
    const url = `https://apicatwork.gerenteboviplan.com.br/animals_in?client=animaltools&dt_init=${dtInit}&dt_end=${dtEnd}`;

    this.logger.log(`🔄 Iniciando sincronização: ${url}`);

    await this.auditService.log(
        'SYNC_START',
        'ExternalApi',
        'SISBOV', 
        null, 
        `Iniciando sincronização do período: ${dtInit} a ${dtEnd}`
    );
    
    try {
      const response = await axios.get(url);
      const externalAnimals = response.data.data || response.data;

      if (!Array.isArray(externalAnimals)) {
        throw new Error('Formato inválido: esperava um array em "data" ou na raiz.');
      }

      let countTotal = 0;
      let countCreated = 0;
      let countUpdated = 0;

      for (const item of externalAnimals) {
        const result = await this.processWebhook(item);
        countTotal++;
        if (result.action === 'CREATED') countCreated++;
        if (result.action === 'UPDATED') countUpdated++;
      }

      const details = `Sincronização concluída. Total: ${countTotal}. Novos: ${countCreated}. Atualizados: ${countUpdated}.`;

      await this.auditService.log(
          'SYNC_SUCCESS',
          'ExternalApi',
          'SISBOV',
          null,
          details
      );

      return { 
          message: `✅ Sincronização concluída!`,
          period: `${dtInit} a ${dtEnd}`,
          stats: { total: countTotal, created: countCreated, updated: countUpdated }
      };

    } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) {
             return { message: 'Nenhum animal encontrado ou alterado neste período.', period: `${dtInit} a ${dtEnd}` };
        }
        
        await this.auditService.log(
            'SYNC_ERROR',
            'ExternalApi',
            'SISBOV',
            null,
            `Falha na sincronização: ${error.message}`
        );
        throw new HttpException(`Falha na API Externa: ${error.message}`, HttpStatus.BAD_GATEWAY);
    }
  }

  // --- MÉTODOS CRUD PADRÃO ---

  create(createAnimalDto: CreateAnimalDto) {
    const animal = this.animalRepository.create(createAnimalDto);
    return this.animalRepository.save(animal);
  }

  async findAll() {
    const animals = await this.animalRepository.find({
      relations: ['mediaFiles'], 
    });
    return animals.map(animal => ({
      ...animal,
      id: animal.id.toString(),
      code: animal.tagCode,
      media: animal.mediaFiles?.map(m => ({
         s3UrlPath: m.s3UrlPath,
         originalDriveUrl: m.originalDriveUrl,
         photoType: m.photoType
      })) || [],
    }));
  }

  async findOne(id: number) {
    const animal = await this.animalRepository.findOne({
      where: { id },
      relations: ['mediaFiles'],
    });

    if (!animal) {
      throw new NotFoundException(`Animal com ID ${id} não encontrado.`);
    }

    const geoMedia = animal.mediaFiles?.find(m => m.latitude && m.longitude);
    const coordinates = geoMedia 
      ? { lat: geoMedia.latitude, lng: geoMedia.longitude } 
      : undefined;

    return {
      ...animal,
      id: animal.id.toString(),
      code: animal.tagCode, 
      coordinates: coordinates,
      media: animal.mediaFiles?.map(m => ({
         s3UrlPath: m.s3UrlPath,
         originalDriveUrl: m.originalDriveUrl,
         latitude: m.latitude,
         longitude: m.longitude
      })) || [],
    };
  }

  async update(id: number, updateAnimalDto: UpdateAnimalDto) {
    const animal = await this.animalRepository.findOne({ where: { id } });
    if (!animal) throw new NotFoundException(`Animal com ID ${id} não encontrado.`);

    await this.animalRepository.update(id, updateAnimalDto);
    
    return this.findOne(id);
  }

  async remove(id: number) {
    const animalEntity = await this.animalRepository.findOneBy({ id });
    if (!animalEntity) {
        throw new NotFoundException(`Animal #${id} não encontrado.`);
    }
    
    await this.animalRepository.remove(animalEntity);
    
    return animalEntity;
  }

  async findUniqueFarms(): Promise<string[]> {
    return this.animalRepository.createQueryBuilder('animal')
      .select('DISTINCT animal.farm', 'farm')
      .where('animal.farm IS NOT NULL')
      .orderBy('animal.farm', 'ASC')
      .getRawMany<FarmResult>() 
      .then(res => res.map(f => f.farm));
  }

  async findUniqueClients(): Promise<string[]> {
    return this.animalRepository.createQueryBuilder('animal')
      .select('DISTINCT animal.client', 'client')
      .where("animal.client IS NOT NULL AND animal.client != ''")
      .orderBy('animal.client', 'ASC')
      .getRawMany<ClientResult>() 
      .then(res => res.map(c => c.client));
  }

  async findUniqueLots(): Promise<string[]> {
    return this.animalRepository.createQueryBuilder('animal')
      .select('DISTINCT animal.lot', 'lot')
      .where("animal.lot IS NOT NULL AND animal.lot != ''")
      .orderBy('animal.lot', 'ASC')
      .getRawMany<LotResult>() 
      .then(res => res.map(l => l.lot));
  }

  // --- S3 HELPER (ATUALIZADO) ---
  private async processDriveImageToS3(driveLink: string, animalCode: string, index: number): Promise<string> {
      const fileIdMatch = driveLink.match(/(?:id=|d\/|folders\/)([a-zA-Z0-9_-]{25,})/);
      
      if (!fileIdMatch) {
          this.logger.warn(`Link do Drive sem ID reconhecido: ${driveLink}`);
          return ''; 
      }
      
      const fileId = fileIdMatch[1];
      
      const urlsToTry = [
          `https://lh3.googleusercontent.com/d/${fileId}`,
          `https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`
      ];

      for (const downloadUrl of urlsToTry) {
          try {
              this.logger.log(`Tentando baixar imagem (ID: ${fileId})...`);
              
              const response = await axios({
                  url: downloadUrl,
                  method: 'GET',
                  responseType: 'arraybuffer',
                  headers: {
                      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                      'Accept': 'image/jpeg,image/png,image/webp,image/*;q=0.8,*/*;q=0.5'
                  },
                  timeout: 15000 
              });

              const mimeType = response.headers['content-type'] || 'image/jpeg';
              
              
              if (!mimeType.includes('text/html')) {
                  const extension = mimeType.split('/')[1] || 'jpg';
                  const buffer = Buffer.from(response.data);
                  
                  const uniqueFileName = `animal/${animalCode}/webhook-${Date.now()}-${index}.${extension}`;

                  // Manda para a AWS S3
                  const s3Url = await this.s3Service.uploadFile(buffer, uniqueFileName, mimeType);
                  return s3Url; // Retorna a URL e sai do loop
              }
              
              this.logger.warn(`Google bloqueou e mandou HTML na tentativa atual...`);

          } catch (error) {
              this.logger.warn(`Falha na rota atual do Google: ${error.message}`);
          }
      }

      // Se o loop terminar e os dois planos falharem:
      this.logger.error(`Erro Definitivo (Animal: ${animalCode}): O Google Drive bloqueou o download de todas as formas.`);
      return ''; 
  }


  // --- MÉTODO NOVO PARA PESQUISA ---
  async findAllForResearch() {
    return this.animalRepository.createQueryBuilder('animal')
      .innerJoinAndSelect('animal.dentalEvaluations', 'dentalEvaluations')
      .leftJoinAndSelect('dentalEvaluations.teeth', 'teeth')
      .orderBy('animal.createdAt', 'DESC')
      .getMany();
  }

  private calculateAgeInMonths(birthDateString: string): number {
    const birthDate = new Date(birthDateString);
    const today = new Date();
    
    const yearsDifference = today.getFullYear() - birthDate.getFullYear();
    const monthsDifference = today.getMonth() - birthDate.getMonth();
    
    return (yearsDifference * 12) + monthsDifference;
  }
   
}
