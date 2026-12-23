import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { startSignIn, type SignInProvider, type SignInStart } from '@/data/sessions/sign-in-methods';
import type { ApiError } from '@/lib/api';

type Props = {
    providers: SignInProvider[];
    start: SignInStart;
    /** after another way to go on */
    divided?: boolean;
    onRefused: (error: Pick<ApiError, 'message' | 'fields'>) => void;
};

export function ProviderButtons({ providers, start, divided, onRefused }: Props) {
    const [going, setGoing] = useState<string | null>(null);
    // Back from the provider may show this page as it was left
    useEffect(() => {
        const shown = () => setGoing(null);
        window.addEventListener('pageshow', shown);
        return () => window.removeEventListener('pageshow', shown);
    }, []);

    const go = async ({ id }: SignInProvider) => {
        setGoing(id);
        const result = await startSignIn(id, start);
        if (result.ok) {
            window.location.assign(result.value.url);
            return;
        }
        setGoing(null);
        onRefused(result.error);
    };

    return <ProviderButtonList providers={providers} divided={divided} going={going} onGo={provider => void go(provider)} />;
}

type ListProps = { providers: SignInProvider[]; divided?: boolean; going: string | null; onGo: (provider: SignInProvider) => void };

export function ProviderButtonList({ providers, divided = false, going, onGo }: ListProps) {
    if (providers.length === 0) {
        return null;
    }
    return (
        <div className="grid gap-3">
            {divided && (
                <div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                    or
                </div>
            )}
            {providers.map(provider => (
                <Button
                    key={provider.id}
                    type="button"
                    variant={divided ? 'outline' : 'default'}
                    className="h-auto min-h-9 whitespace-normal"
                    disabled={going !== null}
                    onClick={() => onGo(provider)}
                >
                    {going === provider.id ? `Going to ${provider.name}...` : `Continue with ${provider.name}`}
                </Button>
            ))}
        </div>
    );
}
