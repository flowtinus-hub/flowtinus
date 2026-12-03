import { z } from 'zod';
import { scriptExports } from '@flowtinus/core';
import { CreateScriptPathHandler, GetScriptHandler, SaveScriptHandler } from '#features/scripts/scripts-handlers';
import { REVISION } from '#features/git/revision';
import { syntaxError } from '#features/scripts/script-syntax';
import { defineTool, failed, id, ok } from './tool';

export const saveScript = defineTool({
    name: 'save_script',
    scope: 'flows:write',
    description:
        "Creates a project script (TypeScript) or replaces its code. A new one: no expectedRevision. An existing one: expectedRevision is the revision get_script (or the last save) gave, as it gave it (a number, or on a local server a string); when the script changed in between (a save, or on a local server an edit of its file) it is refused (conflict) with the current revision, never overwriting a person's change: read it again and apply your change to it. The code is checked for syntax first (refused when it does not compile). Answers the revision and what the script exports. With git off, a change applies to every flow that uses the script, deployed ones included; with git on, it changes the copy being edited (test runs use it), and deployed flows take it once it is committed in the editor; on a local server it is written to the script's file on disk, and deployed flows take it at once.",
    input: {
        projectId: id('the project'),
        path: z.string().describe("folders/name, no .ts (e.g. 'pricing/tax'); new folders are made as needed"),
        content: z.string().describe("the whole code: export functions (a Script Invoker calls them) and types (a Start's input type)"),
        expectedRevision: REVISION.optional().describe('the revision it was based on; omit to create a new script'),
    },
    annotations: { destructiveHint: false, idempotentHint: false },
    editsBranch: true,
    run: async ({ projectId, path, content, expectedRevision }, t) => {
        const error = syntaxError(content);
        if (error) {
            return failed({ code: 'validation', message: `The script does not compile: ${error}. Nothing was saved.` });
        }
        const current = await new GetScriptHandler().handle({ projectId, path }, t.ctx);
        const exports = scriptExports(content);

        if (expectedRevision === undefined) {
            if (current.ok) {
                return failed({
                    code: 'conflict',
                    message: 'This script already exists: read it with get_script and save with its revision.',
                    currentRevision: current.value.revision,
                });
            }
            const created = await new CreateScriptPathHandler().handle({ projectId, path, kind: 'script', content }, t.ctx);
            return created.ok ? ok({ path: created.value.path, revision: created.value.revision, exports }) : failed(created.error);
        }

        if (!current.ok) {
            return failed(current.error);
        }
        if (current.value.revision !== expectedRevision) {
            return failed({
                code: 'conflict',
                message: 'The script changed since it was read: read it again with get_script and apply the change to it.',
                currentRevision: current.value.revision,
            });
        }
        const saved = await new SaveScriptHandler().handle({ projectId, path, content, revision: expectedRevision }, t.ctx);
        if (!saved.ok) {
            const now = await new GetScriptHandler().handle({ projectId, path }, t.ctx);
            return failed({
                ...saved.error,
                ...(saved.error.code === 'conflict' && now.ok ? { currentRevision: now.value.revision } : {}),
            });
        }
        return ok({ path: current.value.path, revision: saved.value.revision, exports });
    },
});
