import { useState, useRef } from 'react';
import { Upload, Check, X, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePresignedUpload, uploadFileToS3 } from '@/api/upload';
import { MAX_FILE_SIZE, photoUrl } from '@/lib/photos';

type UploadState = 'idle' | 'uploading' | 'success' | 'error';

interface PhotoUploadProps {
  vehicleId: string;
  onUploadComplete: (s3Key: string) => void;
  onPhotoRemoved: () => void;
  currentPhotoKey?: string;
}

/** The vehicle's photo: choose, replace or remove it */
export function PhotoUpload({ vehicleId, onUploadComplete, onPhotoRemoved, currentPhotoKey }: PhotoUploadProps) {
  const [uploadState, setUploadState] = useState<UploadState>('idle');
  const [preview, setPreview] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const presignMutation = usePresignedUpload();

  const displayImage = preview ?? (currentPhotoKey ? photoUrl(currentPhotoKey) : null);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_FILE_SIZE) {
      setUploadState('error');
      setErrorMessage('File is too large. Maximum size is 10 MB.');
      return;
    }

    setPreview(URL.createObjectURL(file));
    setUploadState('uploading');
    setErrorMessage(null);

    try {
      const { url, key, contentType } = await presignMutation.mutateAsync({ uploadType: 'vehicle-photo', vehicleId, file });
      await uploadFileToS3(url, file, contentType);
      setUploadState('success');
      onUploadComplete(key);
    } catch (err) {
      setUploadState('error');
      setErrorMessage(err instanceof Error ? err.message : 'Upload failed');
    }
  }

  function handleClear() {
    setPreview(null);
    setUploadState('idle');
    setErrorMessage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (currentPhotoKey) onPhotoRemoved();
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileSelect}
        className="hidden"
        aria-label="Upload Vehicle Photo"
      />

      {displayImage ? (
        <div className="relative">
          <img src={displayImage} alt="Vehicle Photo" className="h-40 w-full rounded-md border object-cover" />
          {uploadState === 'uploading' ? (
            <div className="absolute inset-0 flex items-center justify-center rounded-md bg-black/40">
              <Loader2 className="size-6 animate-spin text-white" />
            </div>
          ) : (
            <Button
              type="button"
              variant="destructive"
              size="icon-xs"
              className="absolute top-1 right-1"
              onClick={handleClear}
              aria-label="Remove file"
            >
              <X />
            </Button>
          )}
          {uploadState === 'success' && (
            <div className="absolute bottom-1 right-1 rounded-full bg-success p-1">
              <Check className="size-3 text-background" />
            </div>
          )}
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="h-28 w-full flex-col gap-1"
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload className="size-6 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">Vehicle Photo</span>
        </Button>
      )}

      {displayImage && uploadState !== 'uploading' && (
        <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
          <Upload className="mr-1 size-3" />
          Change File
        </Button>
      )}

      {uploadState === 'error' && errorMessage && (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
