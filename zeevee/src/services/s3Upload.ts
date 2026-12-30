import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { refreshUploadCredentials, type UploadCredentialsResponse } from "@/services/api";

export interface UploadProgress {
  loaded: number;
  total: number;
  percentage: number;
}

export const uploadToS3 = async (
  uploadInfo: UploadCredentialsResponse,
  file: File,
  onProgress?: (progress: UploadProgress) => void,
): Promise<void> => {
  const { bucket, key, region, assetId } = uploadInfo;

  // Upload credentials last an hour; a feature-length file can take longer, so
  // fresh ones are fetched (for this upload only) a few minutes before they run out
  let current = uploadInfo.credentials;
  const expiresAt = (c: typeof current) => (c.expiration ? new Date(c.expiration) : new Date(Date.now() + 55 * 60 * 1000));
  const credentials = async () => {
    if (expiresAt(current).getTime() - Date.now() < 10 * 60 * 1000) {
      current = await refreshUploadCredentials(assetId);
    }
    return {
      accessKeyId: current.accessKeyId,
      secretAccessKey: current.secretAccessKey,
      sessionToken: current.sessionToken,
      // The SDK asks again shortly before this time
      expiration: new Date(expiresAt(current).getTime() - 4 * 60 * 1000),
    };
  };

  const s3Client = new S3Client({
    region,
    credentials,
    useAccelerateEndpoint: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  const upload = new Upload({
    client: s3Client,
    params: {
      Bucket: bucket,
      Key: key,
      Body: file,
      ContentType: file.type,
    },
    queueSize: 8,
    partSize: 64 * 1024 * 1024,
    leavePartsOnError: false,
  });

  upload.on("httpUploadProgress", (progress) => {
    if (onProgress && progress.loaded && progress.total) {
      onProgress({
        loaded: progress.loaded,
        total: progress.total,
        percentage: Math.round((progress.loaded / progress.total) * 100),
      });
    }
  });

  await upload.done();
};
