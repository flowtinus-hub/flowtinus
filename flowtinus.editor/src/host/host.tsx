import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';

export type Capability = 'navigate' | 'run' | 'runForReal' | 'deploy' | 'triggers' | 'workers' | 'calls' | 'git' | 'download' | 'undo';

const ALL: ReadonlySet<Capability> = new Set([
    'navigate',
    'run',
    'runForReal',
    'deploy',
    'triggers',
    'workers',
    'calls',
    'git',
    'download',
    'undo',
]);

export type HostDocument = {
    readOnly: boolean;
    onChange: (listener: () => void) => () => void;
};

export type RunOff = string | null;

export type OpenScript = (importPath: string) => void;

const HostContext = createContext<ReadonlySet<Capability>>(ALL);

const HostDocumentContext = createContext<HostDocument | null>(null);

const OpenScriptContext = createContext<OpenScript | null>(null);

const RunOffContext = createContext<RunOff>(null);

export function HostProvider({
    can,
    document = null,
    openScript = null,
    runOff = null,
    children,
}: {
    can: readonly Capability[];
    document?: HostDocument | null;
    openScript?: OpenScript | null;
    runOff?: RunOff;
    children: ReactNode;
}) {
    const value = useMemo(() => new Set(can), [can]);
    return (
        <HostContext.Provider value={value}>
            <HostDocumentContext.Provider value={document}>
                <OpenScriptContext.Provider value={openScript}>
                    <RunOffContext.Provider value={runOff}>{children}</RunOffContext.Provider>
                </OpenScriptContext.Provider>
            </HostDocumentContext.Provider>
        </HostContext.Provider>
    );
}

export const useCan = (capability: Capability) => useContext(HostContext).has(capability);

export const useHostDocument = () => useContext(HostDocumentContext);

export const useOpenScript = () => useContext(OpenScriptContext);

export const useRunOff = () => useContext(RunOffContext);

export function Can({ do: capability, fallback = null, children }: { do: Capability; fallback?: ReactNode; children: ReactNode }) {
    return <>{useCan(capability) ? children : fallback}</>;
}

export function AppLink({ children, className, title, ...props }: LinkProps) {
    return useCan('navigate') ? (
        <Link className={className} title={title} {...props}>
            {children}
        </Link>
    ) : (
        <span className={className} title={title}>
            {children}
        </span>
    );
}
