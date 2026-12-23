import { useEffect, useState } from 'react';

const SEARCH_DELAY_MS = 400;

/** a search box's text, applied once typing stops; it follows `applied` when that changes elsewhere (Back, Clear) */
export function useDelayedSearch(applied: string, apply: (search: string) => void) {
    const [search, setSearch] = useState(applied);
    useEffect(() => setSearch(applied), [applied]);
    useEffect(() => {
        if (search.trim() === applied.trim()) {
            return;
        }
        const timer = setTimeout(() => apply(search.trim()), SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    });
    return [search, setSearch] as const;
}
