import { api, type ApiResult } from '@/lib/api';
import type { EventFilter, EventPage, IdentityEvent } from './identity-event';

type EventDto = Omit<IdentityEvent, 'at'> & { at: string };

const midnight = (day: string, daysLater = 0): string | undefined => {
    const date = new Date(`${day}T00:00`);
    if (Number.isNaN(date.getTime())) {
        return undefined;
    }
    date.setDate(date.getDate() + daysLater);
    const iso = date.toISOString();
    // outside the years 1 to 9999, which the api refuses, it bounds nothing
    return /^(?!0000)\d{4}-/.test(iso) ? iso : undefined;
};

export async function listEvents({ from, to, page, ...rest }: EventFilter): Promise<ApiResult<EventPage>> {
    const query = { ...rest, from: midnight(from), to: midnight(to, 1), page: String(page) };
    const given = Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]);
    const result = await api<Omit<EventPage, 'items'> & { items: EventDto[] }>(`/admin/audit?${new URLSearchParams(given)}`);
    if (!result.ok) {
        return result;
    }
    return { ok: true, value: { ...result.value, items: result.value.items.map(event => ({ ...event, at: new Date(event.at) })) } };
}
