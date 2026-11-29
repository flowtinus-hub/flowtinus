// what the page's host offers: the web app offers everything; another host (the VS Code extension) turns off what it
// cannot answer, so its controls are hidden and nothing asks for it, and links to the app's other pages become labels
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';

export type Capability =
    /** links to the app's other pages (projects, folders, runs) */
    | 'navigate'
    | 'run'
    | 'runForReal'
    /** Deploy and Versions */
    | 'deploy'
    /** schedules and webhooks */
    | 'triggers'
    /** the worker tag */
    | 'workers'
    /** the Calls panel (who calls this flow, across the project) */
    | 'calls'
    /** the branch picker, or the local server's HEAD */
    | 'git'
    /** Download and Upload of the flow as a file */
    | 'download'
    /** the canvas's own undo and redo (a host that keeps the file's history, VS Code, has its own) */
    | 'undo';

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

/** a host that keeps the flow's file itself (VS Code, in its text document): the draft is read from it and saved into it */
export type HostDocument = {
    /** the file is not valid now: the canvas keeps its last valid version, read-only */
    readOnly: boolean;
    /** the file changed outside the page (a text edit, an undo): the page reads it again at once; returns the unsubscribe */
    onChange: (listener: () => void) => () => void;
};

/** a host that opens a project's script in its own editor (VS Code), by its import path (`@w/...`) */
export type OpenScript = (importPath: string) => void;

const HostContext = createContext<ReadonlySet<Capability>>(ALL);

const HostDocumentContext = createContext<HostDocument | null>(null);

const OpenScriptContext = createContext<OpenScript | null>(null);

export function HostProvider({
    can,
    document = null,
    openScript = null,
    children,
}: {
    can: readonly Capability[];
    document?: HostDocument | null;
    openScript?: OpenScript | null;
    children: ReactNode;
}) {
    const value = useMemo(() => new Set(can), [can]);
    return (
        <HostContext.Provider value={value}>
            <HostDocumentContext.Provider value={document}>
                <OpenScriptContext.Provider value={openScript}>{children}</OpenScriptContext.Provider>
            </HostDocumentContext.Provider>
        </HostContext.Provider>
    );
}

export const useCan = (capability: Capability) => useContext(HostContext).has(capability);

export const useHostDocument = () => useContext(HostDocumentContext);

export const useOpenScript = () => useContext(OpenScriptContext);

/** its children where the host offers `do`; the fallback (nothing by default) elsewhere */
export function Can({ do: capability, fallback = null, children }: { do: Capability; fallback?: ReactNode; children: ReactNode }) {
    return <>{useCan(capability) ? children : fallback}</>;
}

/** a link to another page of the app; where the host cannot navigate, the same content as a plain label */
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
