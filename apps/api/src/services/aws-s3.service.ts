import { Injectable, Logger } from '@nestjs/common';
import * as AWS from 'aws-sdk';

@Injectable()
export class AwsS3Service {
  private readonly s3: AWS.S3;
  private readonly logger = new Logger(AwsS3Service.name);

  constructor() {
    this.s3 = new AWS.S3({
      region: process.env.AWS_REGION,
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    });
  }

  // Corrigido: Usando a tipagem do Multer corretamente
  async uploadFile(file: any, folder: string): Promise<string> {
    const fileName = `${folder}/${Date.now()}-${file.originalname}`;
    
    // Corrigido: Garantindo que o Bucket seja uma string (usando o '!')
    const params: AWS.S3.PutObjectRequest = {
      Bucket: process.env.AWS_S3_BUCKET_NAME!, // O '!' diz ao TS: "eu garanto que isso existe"
      Key: fileName,
      Body: file.buffer,
      ContentType: file.mimetype,
      ACL: 'public-read',
    };

    try {
      const result = await this.s3.upload(params).promise();
      this.logger.log(`Arquivo enviado com sucesso: ${result.Location}`);
      return result.Location;
    } catch (error) {
      this.logger.error('Erro ao enviar arquivo para o S3', error);
      throw new Error('Falha no upload da imagem');
    }
  }
}