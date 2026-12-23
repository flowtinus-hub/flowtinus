import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ThemeToggle } from './theme-toggle';

export function PublicPage({ title, notice, children }: { title: string; notice?: ReactNode; children: ReactNode }) {
    return (
        <div className="flex min-h-svh flex-col">
            {notice && <div className="sticky top-0 z-10">{notice}</div>}
            <main className="relative flex flex-1 items-center justify-center p-6">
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
        </div>
    );
}
