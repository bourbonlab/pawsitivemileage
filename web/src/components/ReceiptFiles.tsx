import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Upload, X } from 'lucide-react';
import { MAX_RECEIPT_FILES } from '@pawsitivemileage/sdk';
import { Button } from '@/components/ui/button';
import { uploadFileToS3, usePresignedUpload } from '@/api/upload';
import { MAX_FILE_SIZE, isImageKey, photoKeyFilename, photoUrl } from '@/lib/photos';

interface PendingFile {
  id: number;
  name: string;
  /** Why the upload failed; it's still running without one */
  error?: string;
}

interface ReceiptFilesProps {
  vehicleId: string;
  keys: string[];
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
  /** Called with 1 when an upload starts and -1 when it ends */
  onUploading: (change: 1 | -1) => void;
}

/** The photos and documents on a record. Files upload as soon as they're chosen, several at a time. */
export function ReceiptFiles({ vehicleId, keys, onAdd, onRemove, onUploading }: ReceiptFilesProps) {
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  /** Local copies of the images just uploaded, by key, so they aren't downloaded again */
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const urls = useRef<string[]>([]);
  const nextId = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const presign = usePresignedUpload();

  useEffect(() => {
    const created = urls.current;
    return () => created.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const uploading = pending.filter((file) => !file.error).length;
  const free = MAX_RECEIPT_FILES - keys.length - uploading;

  async function upload(file: File) {
    const id = nextId.current++;
    const fail = (error: string) => setPending((files) => files.map((f) => (f.id === id ? { ...f, error } : f)));
    setPending((files) => [...files, { id, name: file.name }]);
    if (file.size > MAX_FILE_SIZE) return fail('Larger than 10 MB');

    onUploading(1);
    try {
      const { url, key, contentType } = await presign.mutateAsync({ uploadType: 'receipt-photo', vehicleId, file });
      await uploadFileToS3(url, file, contentType);
      if (file.type.startsWith('image/') && isImageKey(key)) {
        const preview = URL.createObjectURL(file);
        urls.current.push(preview);
        setPreviews((current) => ({ ...current, [key]: preview }));
      }
      setPending((files) => files.filter((f) => f.id !== id));
      onAdd(key);
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      onUploading(-1);
    }
  }

  function choose(event: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = ''; // so the same file can be chosen again
    setNotice(files.length > free ? `A record can have ${MAX_RECEIPT_FILES} files, so only the first ${free} of these were added.` : null);
    for (const file of files.slice(0, free)) void upload(file);
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        multiple
        accept="image/*,.pdf,.doc,.docx"
        onChange={choose}
        className="hidden"
        aria-label="Upload photos and files"
      />

      {keys.length + pending.length > 0 && (
        <ul className="grid gap-2" aria-label="Files">
          {keys.map((key) => (
            <li key={key} className="flex items-center gap-3 rounded-md border p-2">
              <a href={photoUrl(key)} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center gap-3 text-sm hover:underline">
                {isImageKey(key)
                  ? <img src={previews[key] ?? photoUrl(key)} alt="" className="size-12 shrink-0 rounded border bg-muted object-cover" />
                  : <FileIcon />}
                <span className="truncate">{photoKeyFilename(key)}</span>
              </a>
              <RemoveButton name={photoKeyFilename(key)} onClick={() => onRemove(key)} />
            </li>
          ))}
          {pending.map(({ id, name, error }) => (
            <li key={id} className="flex items-center gap-3 rounded-md border p-2 text-sm">
              {error ? <FileIcon /> : (
                <span className="flex size-12 shrink-0 items-center justify-center rounded border bg-muted">
                  <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{name}</span>
                {error
                  ? <span className="block text-xs text-destructive" role="alert">Not added: {error}</span>
                  : <span className="block text-xs text-muted-foreground" role="status">Uploading…</span>}
              </span>
              {error && <RemoveButton name={name} onClick={() => setPending((files) => files.filter((f) => f.id !== id))} />}
            </li>
          ))}
        </ul>
      )}

      {free > 0 && (
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>
          <Upload /> Add photos or files
        </Button>
      )}
      {notice && <p className="text-xs text-destructive" role="alert">{notice}</p>}
    </div>
  );
}

function FileIcon() {
  return (
    <span className="flex size-12 shrink-0 items-center justify-center rounded border bg-muted">
      <FileText className="size-5 text-muted-foreground" aria-hidden="true" />
    </span>
  );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" onClick={onClick} aria-label={`Remove ${name}`}>
      <X className="size-4" />
    </Button>
  );
}
