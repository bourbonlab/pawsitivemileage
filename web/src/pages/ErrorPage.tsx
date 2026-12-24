import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Shown by the router when a page can't load or crashes */
export default function ErrorPage() {
  return (
    <main role="alert" className="flex min-h-screen flex-col items-center justify-center gap-4 p-4 text-center">
      <TriangleAlert className="size-16 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-2xl font-bold">This page couldn't be shown</h1>
      <p className="text-muted-foreground">Check your connection, then reload the page.</p>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => window.location.reload()}>Reload</Button>
        <Button asChild variant="outline">
          {/* A plain link: it loads the app afresh */}
          <a href="/garage">Back to Garage</a>
        </Button>
      </div>
    </main>
  );
}
