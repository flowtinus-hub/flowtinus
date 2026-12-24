import { useEffect, useRef, useState } from 'react';
import { onProviderReturn, type ProviderReturn } from '@/auth/provider-return';
import { hasUnsentEdits, waitForAutosaves } from '@/auth/unsent-edits';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { refusalText, type SignInProvider } from '@/data/sessions/sign-in-methods';
import type { ApiResult } from '@/lib/api';
import { ProviderButtonList } from './provider-buttons';

type Props = {
    purpose: NonNullable<ProviderReturn['purpose']>;
    providers: SignInProvider[];
    /** `next`: the page to come back to, when this one is left */
    start: (provider: string, next?: string) => Promise<ApiResult<{ url: string }>>;
    divided?: boolean;
    onDone: () => void;
};

type Step = { at: 'choosing' } | { at: 'going' | 'waiting' | 'blocked' | 'leaving' | 'unsaved'; provider: SignInProvider };

const WINDOW = 'popup,width=520,height=720';

/** goes to the provider in a window of its own, so that nothing on this page is lost; only when the browser refuses one, from here */
export function ProviderWindowButtons({ purpose, providers, start, divided, onDone }: Props) {
    const [step, setStep] = useState<Step>({ at: 'choosing' });
    const [failure, setFailure] = useState('');
    const opened = useRef<Window | null>(null);
    const done = useRef(onDone);
    useEffect(() => {
        done.current = onDone;
    });
    const waiting = step.at === 'waiting';
    useEffect(() => {
        if (!waiting) {
            return;
        }
        return onProviderReturn(returned => {
            if (returned.purpose !== null && returned.purpose !== purpose) {
                return;
            }
            setStep({ at: 'choosing' });
            if (returned.refused) {
                setFailure(refusalText(returned.refused));
            } else {
                done.current();
            }
        });
    }, [waiting, purpose]);
    useEffect(() => () => opened.current?.close(), []);

    const refuse = (message: string) => {
        setStep({ at: 'choosing' });
        setFailure(message);
    };

    const open = async (provider: SignInProvider) => {
        setFailure('');
        opened.current?.close();
        // before anything is awaited: a browser lets a window open only during the click
        const apart = window.open('about:blank', '_blank', WINDOW);
        if (!apart) {
            setStep({ at: 'blocked', provider });
            return;
        }
        apart.opener = null;
        opened.current = apart;
        setStep({ at: 'going', provider });
        const started = await start(provider.id);
        if (!started.ok) {
            apart.close();
            refuse(started.error.message);
            return;
        }
        setStep({ at: 'waiting', provider });
        apart.location.replace(started.value.url);
    };

    const leave = async (provider: SignInProvider, unsaved: boolean) => {
        setStep({ at: 'leaving', provider });
        await waitForAutosaves();
        if (!unsaved && hasUnsentEdits()) {
            setStep({ at: 'unsaved', provider });
            return;
        }
        const { pathname, search, hash } = window.location;
        const started = await start(provider.id, `${pathname}${search}${hash}`);
        if (started.ok) {
            window.location.assign(started.value.url);
        } else {
            refuse(started.error.message);
        }
    };

    const leavingFrom = step.at === 'blocked' || step.at === 'unsaved' || step.at === 'leaving' ? step : null;
    return (
        <div className="grid gap-3">
            <ProviderButtonList
                providers={providers}
                divided={divided}
                going={step.at === 'going' || step.at === 'leaving' ? step.provider.id : null}
                onGo={provider => void open(provider)}
            />
            <Refusal text={failure} />
            {step.at === 'waiting' && (
                <p role="status" className="text-sm text-muted-foreground">
                    Go on in the window of {step.provider.name}: this page stays as it is. If you closed it, start again.
                </p>
            )}
            {leavingFrom && (
                <div
                    role="alert"
                    className="grid gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
                >
                    {leavingFrom.at === 'unsaved' ? (
                        <p>This page has changes the server could not save. Leaving it loses them.</p>
                    ) : (
                        <p>
                            Your browser did not open a window. Allow this site to open one and start again, or leave this page for{' '}
                            {leavingFrom.provider.name}: you come back to it, but lose what you typed and did not save, and do again what
                            you were doing.
                        </p>
                    )}
                    <Button
                        type="button"
                        variant="outline"
                        className="h-auto min-h-9 whitespace-normal text-foreground"
                        disabled={leavingFrom.at === 'leaving'}
                        onClick={() => void leave(leavingFrom.provider, leavingFrom.at === 'unsaved')}
                    >
                        {leavingFrom.at === 'unsaved' ? 'Leave without saving' : 'Leave this page'}
                    </Button>
                </div>
            )}
        </div>
    );
}
