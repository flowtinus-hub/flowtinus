import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { ChevronLeft, ChevronRight, RotateCw, ScrollText } from 'lucide-react';
import { FILTER_SELECT, NoMatch } from '@/components/filter-toolbar';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { listEvents } from '@/data/audit/audit-api';
import { ACTION_LABEL, type EventFilter, type EventPage, type IdentityEvent } from '@/data/audit/identity-event';
import { useResource } from '@/data/use-resource';
import { useDelayedSearch } from '@/hooks/use-delayed-search';
import { browserName } from '@/lib/browser-name';
import { formatDate, formatTime } from '@/lib/format';
import { useLocalServer } from '@/lib/server-connection';

const dayOf = (text: string | null) => (text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '');

function filterOf(params: URLSearchParams): EventFilter {
    const action = params.get('event') ?? '';
    const result = params.get('result') ?? '';
    const page = Number(params.get('page'));
    const upTo = params.get('upTo') ?? '';
    return {
        from: dayOf(params.get('from')),
        to: dayOf(params.get('to')),
        user: params.get('user') ?? '',
        action: Object.hasOwn(ACTION_LABEL, action) ? action : '',
        result: result === 'success' || result === 'failure' ? result : '',
        page: Number.isSafeInteger(page) && page > 0 ? page : 1,
        upTo: page > 1 && /^\d{1,18}$/.test(upTo) ? upTo : '',
    };
}

export function AuditPage() {
    const local = useLocalServer();
    const [params, setParams] = useSearchParams();
    const filter = filterOf(params);
    const events = useResource(JSON.stringify(filter), () => listEvents(filter));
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

    const [user, setUser] = useDelayedSearch(filter.user, search => setFilters({ user: search }));

    if (local) {
        return <Navigate to="/" replace />;
    }

    const { page: _page, upTo: _upTo, ...filters } = filter;
    const filtered = Object.values(filters).some(Boolean);

    return (
        <div className="mx-auto flex w-full max-w-screen-2xl flex-1 flex-col gap-6">
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="grid gap-1.5">
                    <h1 className="text-2xl font-semibold tracking-tight">Audit</h1>
                    <p className="text-sm text-muted-foreground">Who signed in to this server, and who changed what someone may do.</p>
                </div>
                <Button variant="outline" size="icon" aria-label="Refresh" title="Refresh" onClick={() => void events.reload()}>
                    <RotateCw />
                </Button>
            </header>

            <div className="flex flex-wrap items-end gap-3">
                <Filter id="from" label="From">
                    <Input
                        id="from"
                        type="date"
                        max={filter.to || undefined}
                        value={filter.from}
                        onChange={e => setFilters({ from: e.target.value })}
                    />
                </Filter>
                <Filter id="to" label="To">
                    <Input
                        id="to"
                        type="date"
                        min={filter.from || undefined}
                        value={filter.to}
                        onChange={e => setFilters({ to: e.target.value })}
                    />
                </Filter>
                <Filter id="user" label="User">
                    <Input id="user" className="w-60" placeholder="Name or email" value={user} onChange={e => setUser(e.target.value)} />
                </Filter>
                <Filter id="event" label="Event">
                    <select
                        id="event"
                        className={FILTER_SELECT}
                        value={filter.action}
                        onChange={e => setFilters({ event: e.target.value })}
                    >
                        <option value="">Any event</option>
                        {Object.entries(ACTION_LABEL).map(([action, label]) => (
                            <option key={action} value={action}>
                                {label}
                            </option>
                        ))}
                    </select>
                </Filter>
                <Filter id="result" label="Result">
                    <select
                        id="result"
                        className={FILTER_SELECT}
                        value={filter.result}
                        onChange={e => setFilters({ result: e.target.value })}
                    >
                        <option value="">Any result</option>
                        <option value="success">Success</option>
                        <option value="failure">Failure</option>
                    </select>
                </Filter>
            </div>

            <ResourceView
                state={events.state}
                onRetry={() => void events.reload()}
                empty={{ icon: ScrollText, text: 'No events yet.' }}
                isEmpty={value => value.total === 0 && !filtered}
            >
                {value =>
                    value.items.length === 0 ? (
                        <NoMatch text="No event fits these filters." onClear={() => setParams({}, { replace: true })} />
                    ) : (
                        <>
                            <EventTable events={value.items} />
                            <Pages
                                value={value}
                                onPage={page => setFilters(page > 1 ? { page: String(page), upTo: value.upTo ?? '' } : { page: '' })}
                            />
                        </>
                    )
                }
            </ResourceView>
        </div>
    );
}

function Filter({ id, label, children }: { id: string; label: string; children: ReactNode }) {
    return (
        <div className="grid gap-1.5">
            <Label htmlFor={id} className="text-xs text-muted-foreground">
                {label}
            </Label>
            {children}
        </div>
    );
}

function EventTable({ events }: { events: IdentityEvent[] }) {
    return (
        <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-sm">
                <thead className="border-b text-left text-xs text-muted-foreground">
                    <tr>
                        {['Date', 'Event', 'By', 'About', 'Address'].map(title => (
                            <th key={title} className="px-4 py-2 font-medium">
                                {title}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y">
                    {events.map(event => (
                        <tr key={event.id} className="align-top">
                            <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">
                                {formatDate(event.at)} <span className="text-muted-foreground">{formatTime(event.at)}</span>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                                {ACTION_LABEL[event.action] ?? event.action}
                                {event.result === 'failure' && (
                                    <span className="ml-2 rounded bg-destructive/10 px-1.5 text-xs text-destructive">Failed</span>
                                )}
                            </td>
                            <td className="px-4 py-2.5">
                                <Actor actor={event.actor} />
                            </td>
                            <td className="px-4 py-2.5">
                                <About event={event} />
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                                {event.address && <span className="font-mono text-xs">{event.address}</span>}
                                {event.browser && (
                                    <span className="block text-xs text-muted-foreground" title={event.browser}>
                                        {browserName(event.browser)}
                                    </span>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function Person({ person }: { person: { name: string; email: string } }) {
    return (
        <>
            {person.name}
            <span className="block text-xs text-muted-foreground">{person.email}</span>
        </>
    );
}

function Actor({ actor }: { actor: IdentityEvent['actor'] }) {
    if (actor.kind === 'user') {
        return <Person person={actor} />;
    }
    return <span className="text-muted-foreground">{actor.kind === 'command' ? 'Command on the server' : 'Not signed in'}</span>;
}

const REFUSED: Record<string, string> = {
    code: 'A code that is wrong, used or expired',
    email: 'An email another user has',
    password: 'A password too weak',
};

function noteOf({ result, target, details }: IdentityEvent): string | null {
    if (result === 'success' || target) {
        return null;
    }
    if (details.refused) {
        return REFUSED[details.refused] ?? details.refused;
    }
    return details.counted === 'address' ? 'Everyone at this address' : 'An email no user has';
}

function About({ event }: { event: IdentityEvent }) {
    const { target, workspace, details } = event;
    const note = noteOf(event);
    if (note) {
        return <span className="text-muted-foreground">{note}</span>;
    }
    return (
        <>
            {target?.type === 'user' && <Person person={target} />}
            {target?.type === 'token' && target.name}
            {workspace && (
                <span className="block text-xs text-muted-foreground">
                    {details.from ?? 'no role'} → {details.to ?? 'no role'} in {workspace.name}
                </span>
            )}
        </>
    );
}

function Pages({ value, onPage }: { value: EventPage; onPage: (page: number) => void }) {
    const { page } = value;
    const last = Math.max(1, Math.ceil(value.total / value.pageSize));
    const first = (page - 1) * value.pageSize + 1;
    return (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
            <span className="tabular-nums">
                {first} to {first + value.items.length - 1} of {value.total.toLocaleString('en-US')}
            </span>
            <span className="flex items-center gap-2 tabular-nums">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
                    <ChevronLeft /> Newer
                </Button>
                Page {page} of {last}
                <Button variant="outline" size="sm" disabled={page >= last} onClick={() => onPage(page + 1)}>
                    Older <ChevronRight />
                </Button>
            </span>
        </nav>
    );
}
