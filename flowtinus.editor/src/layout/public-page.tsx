import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ThemeToggle } from './theme-toggle';

export function PublicPage({ title, children }: { title: string; children: ReactNode }) {
    return (
        <main className="relative flex min-h-svh items-center justify-center p-6">
            <div className="absolute top-4 right-4">
                <ThemeToggle />
            </div>
            <Card className="w-full max-w-sm">
                <CardHeader>
                    <CardTitle>
                        <h1 className="text-xl">{title}</h1>
                    </CardTitle>
                </CardHeader>
                <CardContent>{children}</CardContent>
            </Card>
        </main>
    );
}
