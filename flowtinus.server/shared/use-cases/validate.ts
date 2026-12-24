import { z } from 'zod';
import { fail, success, type UseCaseResult } from './use-case-result';

/** Postgres takes no NUL in a text: unrefused, it is an error of the query */
export const plainText = () => z.string().regex(/^[^\0]*$/, 'Has a character that is not allowed');

export function validate<S extends z.ZodType>(schema: S, input: unknown): UseCaseResult<z.output<S>> {
    const parsed = schema.safeParse(input);
    if (parsed.success) {
        return success(parsed.data);
    }

    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
        const path = issue.path.map(String).join('.') || '_';
        fields[path] ??= issue.message;
    }

    return fail('validation', 'The request has invalid fields.', fields);
}
