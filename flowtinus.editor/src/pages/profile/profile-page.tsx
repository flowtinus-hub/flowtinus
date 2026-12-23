import type { ReactNode } from 'react';
import { useMe } from '@/data/workspaces/use-workspace';
import { listSessions } from '@/data/sessions/sessions-api';
import { getOwnMethods, useSignInMethods } from '@/data/sessions/sign-in-methods';
import { useResource } from '@/data/use-resource';
import type { ApiResult } from '@/lib/api';
import { useHasSignIn } from '@/lib/server-connection';
import { ChangePasswordForm } from './change-password-form';
import { IdentityList } from './identity-list';
import { NameForm } from './name-form';
import { PhotoField } from './photo-field';
import { SessionList } from './session-list';

export function ProfilePage() {
    const { state, reload } = useMe();
    const hasSignIn = useHasSignIn();
    if (state.status !== 'ready') {
        return null;
    }

    return (
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6">
            <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
            <Section title="Personal data">
                {hasSignIn && (
                    <>
                        <PhotoField user={state.me} onChanged={reload} />
                        <NameForm name={state.me.name} onChanged={reload} />
                    </>
                )}
                <dl className="grid gap-4 sm:grid-cols-2">
                    {!hasSignIn && <Field label="Name" value={state.me.name} />}
                    <Field label="Email" value={state.me.email} />
                </dl>
            </Section>
            {hasSignIn && <SignInSections email={state.me.email} />}
        </div>
    );
}

function SignInSections({ email }: { email: string }) {
    const sessions = useResource('sessions', listSessions);
    const { state: methods } = useSignInMethods();
    const own = useResource('own-methods', getOwnMethods);
    const unlink = async (change: Promise<ApiResult<unknown>>) => {
        const result = await own.run(change);
        if (result.ok) {
            void sessions.reload();
        }
        return result;
    };
    const changePassword = async (change: Promise<ApiResult<unknown>>) => {
        const result = await sessions.run(change);
        if (result.ok) {
            void own.reload();
        }
        return result;
    };
    return (
        <>
            <Section title="Sign-in methods">
                {own.state.status === 'ready' && methods.status === 'ready' && (
                    <IdentityList
                        own={own.state.value}
                        providers={methods.value.providers}
                        onLinked={() => void own.reload()}
                        onUnlink={unlink}
                    />
                )}
                {own.state.status === 'error' && <p className="text-sm text-destructive">{own.state.error.message}</p>}
                {methods.status === 'ready' && methods.value.password && <ChangePasswordForm email={email} onChange={changePassword} />}
            </Section>
            <Section title="Sessions">
                <SessionList sessions={sessions} />
            </Section>
        </>
    );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section aria-label={title} className="grid gap-4 rounded-xl border bg-card p-5">
            <h2 className="text-lg font-semibold">{title}</h2>
            {children}
        </section>
    );
}

function Field({ label, value }: { label: string; value: string }) {
    return (
        <div className="grid min-w-0 gap-1">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-sm font-medium break-words">{value}</dd>
        </div>
    );
}
