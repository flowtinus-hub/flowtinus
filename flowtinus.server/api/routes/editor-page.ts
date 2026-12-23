import { plainText } from '#shared/use-cases/validate';

const INSIDE = 'http://inside.invalid';

/** a page of the editor, which looks at it again when it goes there: never another address */
export const EditorPage = plainText()
    .max(2000, 'Too long')
    .refine(
        next => next.startsWith('/') && URL.canParse(next, INSIDE) && new URL(next, INSIDE).origin === INSIDE,
        'Not a page of the editor',
    );
