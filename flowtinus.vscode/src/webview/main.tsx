// The web editor's flow page in the webview, behind the host capabilities: its /api calls go to the extension
// (fetch-shim.ts), the file's errors show as a banner over the canvas, read-only.
import { onExtension, toExtension } from './fetch-shim';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ThemeProvider } from '@/theme/theme-provider';
import { THEME_STORAGE_KEY } from '@/theme/theme';
import { MeProvider } from '@/data/workspaces/use-workspace';
import { WorkspaceScope } from '@/app/workspace-scope';
import { FlowEditorPage } from '@/pages/flow-editor/flow-editor-page';
import { HostProvider, type Capability, type HostDocument } from '@/host/host';
import '@/index.css';
import type { FileError, FlowState } from '../messages';

// Run, the runs, the Calls list and the pins go to the local server, through the extension
const CAN: readonly Capability[] = ['run', 'calls'];

const initial = JSON.parse(document.getElementById('flow-state')!.textContent!) as FlowState;

const vscodeDark = () =>
    !document.body.classList.contains('vscode-light') && !document.body.classList.contains('vscode-high-contrast-light');

// the page follows VS Code's theme (its own toggle still changes it until VS Code's changes)
function followVsCodeTheme() {
    const apply = () => {
        try {
            localStorage.setItem(THEME_STORAGE_KEY, vscodeDark() ? 'dark' : 'light');
        } catch {
            // no storage: the class below is enough for this page
        }
        document.documentElement.classList.toggle('dark', vscodeDark());
    };
    apply();
    new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

const openScript = (importPath: string) => toExtension({ type: 'openScript', importPath });

const changeListeners = new Set<() => void>();
const onChange = (listener: () => void) => {
    changeListeners.add(listener);
    return () => void changeListeners.delete(listener);
};

function Banner({ errors }: { errors: FileError[] }) {
    return (
        <div
            role="alert"
            style={{
                position: 'fixed',
                left: '50%',
                transform: 'translateX(-50%)',
                bottom: 16,
                zIndex: 2147483647,
                maxWidth: 'min(720px, 90vw)',
                background: '#7f1d1d',
                color: '#fff',
                border: '1px solid #ef4444',
                borderRadius: 8,
                padding: '10px 14px',
                font: '13px system-ui, sans-serif',
                boxShadow: '0 8px 24px rgba(0,0,0,.5)',
            }}
        >
            <div style={{ fontWeight: 600, marginBottom: 6 }}>
                This file is not a valid flow ({errors.length} error{errors.length === 1 ? '' : 's'}): the canvas shows its last valid
                version, read-only. Fix the text to edit it here again.
            </div>
            {errors.map((error, i) => (
                <button
                    key={i}
                    type="button"
                    onClick={() => toExtension({ type: 'openText', line: error.line })}
                    style={{
                        display: 'block',
                        textAlign: 'left',
                        background: 'none',
                        border: 0,
                        padding: 0,
                        marginTop: 2,
                        color: 'inherit',
                        cursor: 'pointer',
                        textDecoration: 'underline',
                        whiteSpace: 'pre-wrap',
                    }}
                >
                    {error.line === null ? '' : `Line ${error.line + 1}: `}
                    {error.message.split('\n')[0]}
                </button>
            ))}
        </div>
    );
}

function Webview() {
    const [state, setState] = useState(initial);
    useEffect(
        () =>
            onExtension(message => {
                if (message.type === 'state') {
                    setState(message.state);
                } else if (message.type === 'changed') {
                    changeListeners.forEach(listener => listener());
                }
            }),
        [],
    );
    const readOnly = state.readOnly || state.errors.length > 0;
    const hostDocument = useMemo<HostDocument>(() => ({ readOnly, onChange }), [readOnly]);
    const router = useMemo(
        () =>
            createMemoryRouter(
                [
                    {
                        path: '/w/:ws/projects/:projectId/flows/:flowId',
                        element: <WorkspaceScope />,
                        children: [{ index: true, element: <FlowEditorPage /> }],
                    },
                ],
                { initialEntries: [`/w/${initial.workspace}/projects/${initial.projectId}/flows/${initial.flowId}`] },
            ),
        [],
    );
    return (
        <HostProvider can={CAN} document={hostDocument} openScript={openScript}>
            <RouterProvider router={router} />
            {state.errors.length > 0 && <Banner errors={state.errors} />}
        </HostProvider>
    );
}

followVsCodeTheme();
createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <ThemeProvider>
            <TooltipProvider>
                <MeProvider>
                    <Webview />
                </MeProvider>
            </TooltipProvider>
        </ThemeProvider>
    </StrictMode>,
);
