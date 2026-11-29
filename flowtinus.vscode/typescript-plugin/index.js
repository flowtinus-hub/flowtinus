// A TypeScript server plugin (tsserver loads it as CommonJS, by its package name): in a project whose tsconfig maps
// @w/... (flowtinus tsconfig), what TypeScript writes as an import (auto import, its quick fixes, Move to file) takes
// the @w/... path, since a relative import fails when the script runs. Other projects are left as they are.

const NON_RELATIVE = { importModuleSpecifierPreference: 'non-relative' };

module.exports = function init() {
    return {
        create(info) {
            const service = info.languageService;
            const flows = () => Object.keys(info.project.getCompilerOptions().paths ?? {}).some(path => path.startsWith('@w/'));
            const prefer = preferences => (flows() ? { ...preferences, ...NON_RELATIVE } : preferences);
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
            };
        },
    };
};
