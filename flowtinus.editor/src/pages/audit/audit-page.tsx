import { Navigate, useSearchParams } from 'react-router';
import { RotateCw, ScrollText } from 'lucide-react';
import { Filter, FILTER_SELECT, NoMatch } from '@/components/filter-toolbar';
import { Pages } from '@/components/pages';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { listEvents } from '@/data/audit/audit-api';
import { ACTION_LABEL, type EventFilter, type IdentityEvent } from '@/data/audit/identity-event';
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
                                back="Newer"
                                forward="Older"
                                onPage={page => setFilters(page > 1 ? { page: String(page), upTo: value.upTo ?? '' } : { page: '' })}
                            />
                        </>
                    )
                }
            </ResourceView>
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
    cancelled: 'Not finished at the provider',
    failed: 'An answer of the provider that is not valid',
    unavailable: 'The provider did not answer',
    'unknown-user': 'An identity no active user has',
    'identity-taken': 'An identity another user has',
    'email-missing': 'No email from the provider',
    'email-unverified': 'An email the provider does not say is verified',
    'email-mismatch': 'Another email at the provider',
    'link-void': 'A link used, replaced or expired',
    'email-invited': 'The email of an invited user, who has to use the invitation',
    'email-deactivated': 'The email of a deactivated user',
    'email-of-user': 'An email that is, or was, of a user it is not linked to',
    'email-of-nobody': 'An email no user has',
    'email-not-taken': 'An email of no domain provisioned',
    'session-changed': 'The session ended or changed meanwhile',
    'not-recent': 'Too long since the last authentication',
};

function RefusedBy({ details }: { details: IdentityEvent['details'] }) {
    const reason = details.refused && (REFUSED[details.refused] ?? details.refused);
    return (
        reason && (
            <span className="block text-xs text-muted-foreground">
                {reason}
                {details.email && `: ${details.email}`}
            </span>
        )
    );
}

function noteOf({ result, target, details }: IdentityEvent): string | null {
    if (result === 'success' || target) {
        return null;
    }
    if (details.refused) {
        const reason = REFUSED[details.refused] ?? details.refused;
        return details.email ? `${reason}: ${details.email}` : reason;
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
            <RefusedBy details={details} />
            {details.by === 'email' && <span className="block text-xs text-muted-foreground">By the email {details.method} proved</span>}
            {details.by === 'emergency' && <span className="block text-xs text-muted-foreground">In an emergency recovery</span>}
            {details.emailAtProvider && (
                <span className="block text-xs text-muted-foreground">
                    Email at {details.method}: {details.emailAtProvider}
                </span>
            )}
            {event.action === 'email-changed' && (
                <span className="block text-xs text-muted-foreground">
                    {details.from} → {details.to}
                </span>
            )}
        </>
    );
}
