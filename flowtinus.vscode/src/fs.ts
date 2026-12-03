import { readdirSync, readFileSync, statSync } from 'node:fs';

export const isFolder = (fsPath: string): boolean => {
    try {
        return statSync(fsPath).isDirectory();
    } catch {
        return false;
    }
};

export const readText = (fsPath: string): string | undefined => {
    try {
        return readFileSync(fsPath, 'utf8');
    } catch {
        return undefined;
    }
};

export const subfolders = (fsPath: string): string[] => {
    try {
        return readdirSync(fsPath, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
            .sort();
    } catch {
        return [];
    }
};
