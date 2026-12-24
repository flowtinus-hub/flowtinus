import { useSearchParams } from 'react-router';

export function usePagedFilters() {
    const [params, setParams] = useSearchParams();
    const page = Number(params.get('page'));

    const setFilters = (changes: Record<string, string>) =>
        setParams(
            current => {
                const next = new URLSearchParams(current);
                next.delete('page');
                next.delete('upTo');
                Object.entries(changes).forEach(([key, value]) => (value ? next.set(key, value) : next.delete(key)));
                return next;
            },
            { replace: !('page' in changes) },
        );

    return {
        params,
        page: Number.isSafeInteger(page) && page > 0 ? page : 1,
        setFilters,
        clear: () => setParams({}, { replace: true }),
    };
}
