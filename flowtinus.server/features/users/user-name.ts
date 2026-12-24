import { plainText } from '#shared/use-cases/validate';

/** git takes no author whose name has only punctuation, and drops or splits a line at a control character */
export const userName = () =>
    plainText()
        .trim()
        .min(1, 'Required')
        .max(100, 'At most 100 characters')
        .regex(/^\P{Cc}*$/u, 'Has a character that is not allowed')
        .regex(/[\p{L}\p{N}]/u, 'Needs a letter or a number');
