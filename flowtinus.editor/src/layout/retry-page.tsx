import { Button } from '@/components/ui/button';
import { PublicPage } from './public-page';

export const RetryPage = ({ title, message, onRetry }: { title: string; message: string; onRetry: () => Promise<void> }) => (
    <PublicPage title={title}>
        <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">{message}</p>
            <Button variant="outline" onClick={() => void onRetry()}>
                Try again
            </Button>
        </div>
    </PublicPage>
);
