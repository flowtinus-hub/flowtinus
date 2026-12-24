import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Props = {
    value: { items: unknown[]; total: number; page: number; pageSize: number };
    back: string;
    forward: string;
    onPage: (page: number) => void;
};

export function Pages({ value, back, forward, onPage }: Props) {
    const { page } = value;
    const last = Math.max(1, Math.ceil(value.total / value.pageSize));
    const first = (page - 1) * value.pageSize + 1;
    return (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
            <span className="tabular-nums">
                {first} to {first + value.items.length - 1} of {value.total.toLocaleString('en-US')}
            </span>
            <span className="flex items-center gap-2 tabular-nums">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
                    <ChevronLeft /> {back}
                </Button>
                Page {page} of {last}
                <Button variant="outline" size="sm" disabled={page >= last} onClick={() => onPage(page + 1)}>
                    {forward} <ChevronRight />
                </Button>
            </span>
        </nav>
    );
}
