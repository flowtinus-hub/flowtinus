const NON_RELATIVE = { importModuleSpecifierPreference: 'non-relative' };

const FLOWS_IMPORT = /^['"]?@w\//;

const samePath = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

module.exports = function init() {
    return {
        create(info) {
            const service = info.languageService;
            const flows = () => Object.keys(info.project.getCompilerOptions().paths ?? {}).some(path => path.startsWith('@w/'));
            const prefer = preferences => (flows() ? { ...preferences, ...NON_RELATIVE } : preferences);
            const withoutFlowtinusEdits = edits => {
                const config = info.project.getProjectName();
                const program = service.getProgram();
                return edits
                    .filter(edit => !samePath(edit.fileName, config))
                    .map(edit => {
                        const text = program?.getSourceFile(edit.fileName)?.text ?? '';
                        const changes = edit.textChanges.filter(
                            change =>
                                !FLOWS_IMPORT.test(change.newText) &&
                                !FLOWS_IMPORT.test(text.slice(change.span.start, change.span.start + change.span.length)),
                        );
                        return { ...edit, textChanges: changes };
                    })
                    .filter(edit => edit.textChanges.length > 0);
            };
            return {
                ...service,
                getCompletionsAtPosition: (fileName, position, options, formatting) =>
                    service.getCompletionsAtPosition(fileName, position, prefer(options), formatting),
                getCompletionEntryDetails: (fileName, position, name, formatting, source, preferences, data) =>
                    service.getCompletionEntryDetails(fileName, position, name, formatting, source, prefer(preferences), data),
                getCodeFixesAtPosition: (fileName, start, end, codes, formatting, preferences) =>
                    service.getCodeFixesAtPosition(fileName, start, end, codes, formatting, prefer(preferences)),
                getCombinedCodeFix: (scope, fixId, formatting, preferences) =>
                    service.getCombinedCodeFix(scope, fixId, formatting, prefer(preferences)),
                getEditsForRefactor: (fileName, formatting, range, refactor, action, preferences, args) =>
                    service.getEditsForRefactor(fileName, formatting, range, refactor, action, prefer(preferences), args),
                getEditsForFileRename: (oldFilePath, newFilePath, formatting, preferences) => {
                    const edits = service.getEditsForFileRename(oldFilePath, newFilePath, formatting, preferences);
                    return flows() ? withoutFlowtinusEdits(edits) : edits;
                },
            };
        },
    };
};
