export type FileError = { message: string; line: number | null };

export type FlowState = {
    workspace: string;
    projectId: string;
    flowId: string;
    readOnly: boolean;
    errors: FileError[];
    runOff: string | null;
};

export type ToExtension =
    | { type: 'api'; id: number; method: string; path: string; body: unknown }
    | { type: 'ready' }
    | { type: 'flushed' }
    | { type: 'openText'; line: number | null }
    | { type: 'openScript'; importPath: string };

export type FromExtension =
    | { type: 'answer'; id: number; status: number; body: unknown }
    | { type: 'flush' }
    | { type: 'state'; state: FlowState }
    | { type: 'changed' }
    | { type: 'scriptsChanged' };
