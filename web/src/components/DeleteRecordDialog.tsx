import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface DeleteRecordDialogProps {
  title: string;
  /** What is being deleted, e.g. its date and cost */
  description: string;
  fileCount: number;
  onConfirm: () => void;
  onClose: () => void;
}

/** Asks before a fill-up or maintenance record is deleted: neither it nor its files can be brought back */
export function DeleteRecordDialog({ title, description, fileCount, onConfirm, onClose }: DeleteRecordDialogProps) {
  const files = fileCount === 0 ? '' : fileCount === 1 ? ' Its file is deleted too.' : ` Its ${fileCount} files are deleted too.`;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}{files} This can't be undone.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={() => { onConfirm(); onClose(); }}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
