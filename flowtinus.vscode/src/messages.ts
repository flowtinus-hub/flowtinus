// what the webview and the extension say to each other

/** an error of the file as the banner lists it: its line (0-based) when known */
export type FileError = { message: string; line: number | null };

/** what the page opens (its route's params), and the file's state */
export type FlowState = {
    workspace: string;
    projectId: string;
    flowId: string;
    /** a side of a diff, a version: shown, never written */
    readOnly: boolean;
    /** the text does not read as a flow: the canvas keeps its last valid version, read-only */
    errors: FileError[];
};

export type ToExtension =
    | { type: 'api'; id: number; method: string; path: string; body: unknown }
    | { type: 'flushed' }
    | { type: 'openText'; line: number | null }
    /** a Script Invoker's script, opened in VS Code's own editor */
    | { type: 'openScript'; importPath: string };

export type FromExtension =
    | { type: 'answer'; id: number; status: number; body: unknown }
    | { type: 'flush' }
    | { type: 'state'; state: FlowState }
    /** the document changed outside the page */
    | { type: 'changed' };
